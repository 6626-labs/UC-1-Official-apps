package main

// Source control for Code projects, with go-git (pure Go: the image needs
// no git binary). Everything local (status, staging, commits, branches)
// works in any project. Clone, pull, push and publish talk to the Git app
// through the platform link socket (ADR-0019 in the platform repository),
// which exists only while the Git app is installed and running; Code has no
// network otherwise.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/go-git/go-billy/v5/osfs"
	git "github.com/go-git/go-git/v5"
	"github.com/go-git/go-git/v5/config"
	"github.com/go-git/go-git/v5/plumbing"
	"github.com/go-git/go-git/v5/plumbing/cache"
	"github.com/go-git/go-git/v5/plumbing/format/index"
	"github.com/go-git/go-git/v5/plumbing/object"
	"github.com/go-git/go-git/v5/plumbing/transport"
	"github.com/go-git/go-git/v5/plumbing/transport/client"
	githttp "github.com/go-git/go-git/v5/plumbing/transport/http"
	"github.com/go-git/go-git/v5/storage/filesystem"
)

// linkHost is the host name used for the Git app in remote URLs; requests
// to it go through the link socket.
const linkHost = "git.uc1"

var errNoLink = errors.New("the Git app is not installed or not running")

// gitLink reaches the Git app through the platform's link socket.
type gitLink struct {
	sock string
	http *http.Client
}

func newGitLink(sock string) *gitLink {
	l := &gitLink{sock: sock}
	l.http = &http.Client{
		Timeout: 10 * time.Minute,
		Transport: &http.Transport{
			DialContext: func(ctx context.Context, _, addr string) (net.Conn, error) {
				host, _, _ := net.SplitHostPort(addr)
				if host != linkHost {
					return nil, fmt.Errorf("Code has no network access (only the Git app is reachable)")
				}
				return (&net.Dialer{}).DialContext(ctx, "unix", l.sock)
			},
			MaxIdleConns:    2,
			IdleConnTimeout: 30 * time.Second,
		},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	// Every http:// remote goes through the link; nothing else is reachable.
	client.InstallProtocol("http", githttp.NewClient(l.http))
	return l
}

// available reports whether the Git app can be reached now.
func (l *gitLink) available() bool {
	fi, err := os.Stat(l.sock)
	return err == nil && fi.Mode()&os.ModeSocket != 0
}

func repoURL(name string) string { return "http://" + linkHost + "/" + url.PathEscape(name) + ".git" }

// repoFromURL returns the Git app repository a remote URL points at.
func repoFromURL(u string) (string, bool) {
	rest, ok := strings.CutPrefix(u, "http://"+linkHost+"/")
	if !ok {
		return "", false
	}
	name, ok := strings.CutSuffix(rest, ".git")
	return name, ok && name != "" && !strings.Contains(name, "/")
}

type linkedRepo struct {
	Name        string    `json:"name"`
	Description string    `json:"description,omitempty"`
	Updated     time.Time `json:"updated"`
	Empty       bool      `json:"empty"`
}

func (l *gitLink) repos(ctx context.Context) ([]linkedRepo, error) {
	if !l.available() {
		return nil, errNoLink
	}
	req, _ := http.NewRequestWithContext(ctx, "GET", "http://"+linkHost+"/api/repos", nil)
	res, err := l.http.Do(req)
	if err != nil {
		return nil, errNoLink
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("the Git app answered %d; update it to list repositories", res.StatusCode)
	}
	var out []linkedRepo
	if err := jsonDecode(res.Body, &out); err != nil {
		return nil, err
	}
	return out, nil
}

// create makes an empty repository in the Git app (its New form).
func (l *gitLink) create(ctx context.Context, name, desc string) error {
	if !l.available() {
		return errNoLink
	}
	form := url.Values{"name": {name}, "description": {desc}}
	req, _ := http.NewRequestWithContext(ctx, "POST", "http://"+linkHost+"/new", strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	res, err := l.http.Do(req)
	if err != nil {
		return errNoLink
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusSeeOther || res.StatusCode == http.StatusFound {
		return nil
	}
	body, _ := io.ReadAll(io.LimitReader(res.Body, 64<<10))
	if strings.Contains(string(body), "already exists") {
		return gitErr("The Git app already has a repository named " + name + ".")
	}
	return gitErr("The Git app could not create the repository " + name + ".")
}

// ---- repository access ------------------------------------------------------------------

// gitErr is a message meant for the person, shown as is.
type gitErr string

func (e gitErr) Error() string { return string(e) }

type gitOps struct {
	ws   *workspace
	dir  string // workspace directory on disk
	link *gitLink
	mu   sync.Mutex // one git operation at a time
}

// open opens the repository of a project ("site"). Both file systems are
// bound to the project directory, so symlinks cannot lead outside it.
func (g *gitOps) open(project string) (*git.Repository, error) {
	dir := filepath.Join(g.dir, project)
	if _, err := os.Lstat(filepath.Join(dir, ".git")); err != nil {
		return nil, errNotRepo
	}
	st := filesystem.NewStorage(osfs.New(filepath.Join(dir, ".git"), osfs.WithBoundOS()), cache.NewObjectLRUDefault())
	return git.Open(st, osfs.New(dir, osfs.WithBoundOS()))
}

var errNotRepo = gitErr("This project is not a Git repository.")

func projectOf(p string) (string, error) {
	c, err := clean(p)
	if err != nil || strings.Contains(c, "/") {
		return "", errBadPath
	}
	return c, nil
}

// ---- status -----------------------------------------------------------------------------------

type gitFile struct {
	Path     string `json:"path"`     // relative to the project
	Staging  string `json:"staging"`  // index vs HEAD: M A D R ? U or " "
	Worktree string `json:"worktree"` // working tree vs index
}

type gitStatus struct {
	Repo     bool      `json:"repo"`
	Link     bool      `json:"link"` // the Git app is reachable
	Branch   string    `json:"branch,omitempty"`
	Head     string    `json:"head,omitempty"`
	Detached bool      `json:"detached,omitempty"`
	Remote   string    `json:"remote,omitempty"` // Git app repository name, if origin is one
	Upstream bool      `json:"upstream"`         // the branch exists in the remote
	Ahead    int       `json:"ahead"`
	Behind   int       `json:"behind"`
	Files    []gitFile `json:"files"`
}

func (g *gitOps) status(project string) (gitStatus, error) {
	st := gitStatus{Link: g.link.available(), Files: []gitFile{}}
	r, err := g.open(project)
	if errors.Is(err, errNotRepo) {
		return st, nil
	}
	if err != nil {
		return st, err
	}
	st.Repo = true
	if head, err := r.Head(); err == nil {
		st.Head = head.Hash().String()[:7]
		if head.Name().IsBranch() {
			st.Branch = head.Name().Short()
		} else {
			st.Detached = true
		}
	} else if ref, err := r.Storer.Reference(plumbing.HEAD); err == nil && ref.Type() == plumbing.SymbolicReference {
		st.Branch = ref.Target().Short() // no commit yet
	}
	if rem, err := r.Remote("origin"); err == nil && len(rem.Config().URLs) > 0 {
		if name, ok := repoFromURL(rem.Config().URLs[0]); ok {
			st.Remote = name
		}
	}
	if st.Branch != "" && st.Remote != "" {
		st.Ahead, st.Behind, st.Upstream = aheadBehind(r, st.Branch)
	}
	w, err := r.Worktree()
	if err != nil {
		return st, err
	}
	s, err := w.Status()
	if err != nil {
		return st, err
	}
	for p, fs := range s {
		if fs.Staging == git.Unmodified && fs.Worktree == git.Unmodified {
			continue
		}
		st.Files = append(st.Files, gitFile{Path: p, Staging: string(fs.Staging), Worktree: string(fs.Worktree)})
	}
	sort.Slice(st.Files, func(i, j int) bool { return st.Files[i].Path < st.Files[j].Path })
	return st, nil
}

// aheadBehind counts commits between the branch and origin's copy of it
// (bounded: a device-sized walk, not a full graph analysis).
func aheadBehind(r *git.Repository, branch string) (ahead, behind int, upstream bool) {
	local, err1 := r.Reference(plumbing.NewBranchReferenceName(branch), true)
	remote, err2 := r.Reference(plumbing.NewRemoteReferenceName("origin", branch), true)
	if err1 != nil {
		return 0, 0, false
	}
	if err2 != nil {
		return 0, 0, false
	}
	const limit = 5000
	ancestors := func(h plumbing.Hash) map[plumbing.Hash]bool {
		seen := map[plumbing.Hash]bool{}
		c, err := r.CommitObject(h)
		if err != nil {
			return seen
		}
		it := object.NewCommitPreorderIter(c, nil, nil)
		_ = it.ForEach(func(c *object.Commit) error {
			seen[c.Hash] = true
			if len(seen) >= limit {
				return io.EOF
			}
			return nil
		})
		return seen
	}
	a, b := ancestors(local.Hash()), ancestors(remote.Hash())
	for h := range a {
		if !b[h] {
			ahead++
		}
	}
	for h := range b {
		if !a[h] {
			behind++
		}
	}
	return ahead, behind, true
}

// ---- staging -----------------------------------------------------------------------------------

func (g *gitOps) stage(project string, paths []string) error {
	r, err := g.open(project)
	if err != nil {
		return err
	}
	w, err := r.Worktree()
	if err != nil {
		return err
	}
	s, err := w.Status()
	if err != nil {
		return err
	}
	if paths == nil { // everything
		for p := range s {
			paths = append(paths, p)
		}
	}
	idx, err := r.Storer.Index()
	if err != nil {
		return err
	}
	var deleted []string
	for _, p := range paths {
		if !safeRel(p) {
			return errBadPath
		}
		if fs, ok := s[p]; ok && fs.Worktree == git.Deleted {
			deleted = append(deleted, p)
			continue
		}
		if _, err := w.Add(p); err != nil {
			return err
		}
	}
	if len(deleted) > 0 {
		if idx, err = r.Storer.Index(); err != nil {
			return err
		}
		for _, p := range deleted {
			_, _ = idx.Remove(p)
		}
		return r.Storer.SetIndex(idx)
	}
	return nil
}

// unstage puts index entries back to HEAD (or drops them before the first
// commit), leaving the working tree alone.
func (g *gitOps) unstage(project string, paths []string) error {
	r, err := g.open(project)
	if err != nil {
		return err
	}
	idx, err := r.Storer.Index()
	if err != nil {
		return err
	}
	var tree *object.Tree
	if head, err := r.Head(); err == nil {
		if c, err := r.CommitObject(head.Hash()); err == nil {
			tree, _ = c.Tree()
		}
	}
	if paths == nil {
		for _, e := range idx.Entries {
			paths = append(paths, e.Name)
		}
		if tree != nil {
			_ = tree.Files().ForEach(func(f *object.File) error { paths = append(paths, f.Name); return nil })
		}
	}
	for _, p := range paths {
		if !safeRel(p) {
			return errBadPath
		}
		var f *object.File
		if tree != nil {
			f, _ = tree.File(p)
		}
		if f == nil {
			_, _ = idx.Remove(p)
			continue
		}
		e, err := idx.Entry(p)
		if err != nil {
			e = idx.Add(p)
		}
		e.Hash, e.Mode = f.Hash, f.Mode
		e.Size, e.ModifiedAt = 0, time.Time{} // forces a re-check against the file
	}
	return r.Storer.SetIndex(idx)
}

// discard throws away working-tree changes: tracked files go back to their
// staged (or committed) content, untracked files are deleted.
func (g *gitOps) discard(project string, paths []string) error {
	r, err := g.open(project)
	if err != nil {
		return err
	}
	idx, err := r.Storer.Index()
	if err != nil {
		return err
	}
	for _, p := range paths {
		if !safeRel(p) {
			return errBadPath
		}
		full := project + "/" + p
		e, err := idx.Entry(p)
		if errors.Is(err, index.ErrEntryNotFound) {
			if err := g.ws.root.Remove(full); err != nil && !errors.Is(err, os.ErrNotExist) {
				return err
			}
			continue
		}
		if err != nil {
			return err
		}
		blob, err := r.BlobObject(e.Hash)
		if err != nil {
			return err
		}
		rd, err := blob.Reader()
		if err != nil {
			return err
		}
		data, err := io.ReadAll(io.LimitReader(rd, 64<<20))
		rd.Close()
		if err != nil {
			return err
		}
		if err := g.ws.root.MkdirAll(path.Dir(full), 0o755); err != nil {
			return err
		}
		if err := writeAtomic(g.ws.root, full, data); err != nil {
			return err
		}
	}
	return nil
}

func writeAtomic(root *os.Root, p string, data []byte) error {
	tmp := p + ".uc1-saving"
	f, err := root.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o644)
	if err != nil {
		return err
	}
	if _, err := f.Write(data); err != nil {
		f.Close()
		root.Remove(tmp)
		return err
	}
	f.Close()
	return root.Rename(tmp, p)
}

// safeRel checks a path inside a project as git sees it.
func safeRel(p string) bool {
	if p == "" || strings.HasPrefix(p, "/") || strings.Contains(p, "\\") || strings.ContainsRune(p, 0) {
		return false
	}
	for _, s := range strings.Split(p, "/") {
		if s == "" || s == "." || s == ".." || s == ".git" {
			return false
		}
	}
	return true
}

// ---- commits & history ----------------------------------------------------------------------------

type signature struct {
	Name  string `json:"name"`
	Email string `json:"email"`
}

func (g *gitOps) commit(project, message string, all bool, who signature) (string, error) {
	message = strings.TrimSpace(message)
	if message == "" {
		return "", gitErr("Type a commit message.")
	}
	r, err := g.open(project)
	if err != nil {
		return "", err
	}
	w, err := r.Worktree()
	if err != nil {
		return "", err
	}
	s, err := w.Status()
	if err != nil {
		return "", err
	}
	staged := 0
	for _, fs := range s {
		if fs.Staging != git.Unmodified && fs.Staging != git.Untracked {
			staged++
		}
	}
	if staged == 0 {
		if !all || len(s) == 0 {
			return "", gitErr("There are no staged changes to commit.")
		}
		if err := g.stage(project, nil); err != nil {
			return "", err
		}
	}
	h, err := w.Commit(message, &git.CommitOptions{Author: &object.Signature{Name: who.Name, Email: who.Email, When: time.Now()}})
	if err != nil {
		return "", err
	}
	return h.String()[:7], nil
}

type commitInfo struct {
	Hash    string    `json:"hash"`
	Message string    `json:"message"`
	Author  string    `json:"author"`
	When    time.Time `json:"when"`
}

func (g *gitOps) log(project string, n int) ([]commitInfo, error) {
	r, err := g.open(project)
	if err != nil {
		return nil, err
	}
	out := []commitInfo{}
	head, err := r.Head()
	if err != nil {
		return out, nil // no commits yet
	}
	it, err := r.Log(&git.LogOptions{From: head.Hash()})
	if err != nil {
		return nil, err
	}
	_ = it.ForEach(func(c *object.Commit) error {
		out = append(out, commitInfo{Hash: c.Hash.String()[:7], Message: strings.TrimSpace(c.Message), Author: c.Author.Name, When: c.Author.When})
		if len(out) >= n {
			return io.EOF
		}
		return nil
	})
	return out, nil
}

// show returns a file as committed (ref "HEAD") or staged (ref "INDEX"),
// for the diff editor. A file that is not there is empty.
func (g *gitOps) show(project, p, ref string) (string, error) {
	if !safeRel(p) {
		return "", errBadPath
	}
	r, err := g.open(project)
	if err != nil {
		return "", err
	}
	var hash plumbing.Hash
	if ref == "INDEX" {
		idx, err := r.Storer.Index()
		if err != nil {
			return "", err
		}
		e, err := idx.Entry(p)
		if err != nil {
			return "", nil
		}
		hash = e.Hash
	} else {
		head, err := r.Head()
		if err != nil {
			return "", nil
		}
		c, err := r.CommitObject(head.Hash())
		if err != nil {
			return "", err
		}
		f, err := c.File(p)
		if err != nil {
			return "", nil
		}
		hash = f.Hash
	}
	blob, err := r.BlobObject(hash)
	if err != nil {
		return "", err
	}
	if blob.Size > maxEditable {
		return "", errTooBig
	}
	rd, err := blob.Reader()
	if err != nil {
		return "", err
	}
	defer rd.Close()
	data, err := io.ReadAll(rd)
	return string(data), err
}

// ---- branches -------------------------------------------------------------------------------------

type branchList struct {
	Current string   `json:"current"`
	Local   []string `json:"local"`
	Remote  []string `json:"remote"` // branches only on the Git app
}

func (g *gitOps) branches(project string) (branchList, error) {
	out := branchList{Local: []string{}, Remote: []string{}}
	r, err := g.open(project)
	if err != nil {
		return out, err
	}
	if head, err := r.Head(); err == nil && head.Name().IsBranch() {
		out.Current = head.Name().Short()
	}
	local := map[string]bool{}
	if it, err := r.Branches(); err == nil {
		_ = it.ForEach(func(ref *plumbing.Reference) error {
			local[ref.Name().Short()] = true
			out.Local = append(out.Local, ref.Name().Short())
			return nil
		})
	}
	if it, err := r.References(); err == nil {
		_ = it.ForEach(func(ref *plumbing.Reference) error {
			n := ref.Name()
			if n.IsRemote() && strings.HasPrefix(n.String(), "refs/remotes/origin/") {
				b := strings.TrimPrefix(n.String(), "refs/remotes/origin/")
				if b != "HEAD" && !local[b] {
					out.Remote = append(out.Remote, b)
				}
			}
			return nil
		})
	}
	sort.Strings(out.Local)
	sort.Strings(out.Remote)
	return out, nil
}

var branchName = func(s string) bool {
	if s == "" || len(s) > 200 || strings.HasPrefix(s, "-") || strings.HasPrefix(s, "/") || strings.HasSuffix(s, "/") ||
		strings.HasSuffix(s, ".lock") || strings.Contains(s, "..") || strings.Contains(s, "//") || strings.Contains(s, "@{") {
		return false
	}
	for _, c := range s {
		if c <= ' ' || strings.ContainsRune("~^:?*[\\\x7f", c) {
			return false
		}
	}
	return true
}

// checkout switches branch, creating it from HEAD (create) or from the Git
// app's branch of that name. Local changes are kept.
func (g *gitOps) checkout(project, branch string, create bool) error {
	if !branchName(branch) {
		return gitErr("That is not a valid branch name.")
	}
	r, err := g.open(project)
	if err != nil {
		return err
	}
	w, err := r.Worktree()
	if err != nil {
		return err
	}
	name := plumbing.NewBranchReferenceName(branch)
	opts := &git.CheckoutOptions{Branch: name, Keep: true}
	if _, err := r.Reference(name, false); err != nil {
		if create {
			head, err := r.Head()
			if err != nil {
				// No commit yet: just point HEAD at the new branch.
				return r.Storer.SetReference(plumbing.NewSymbolicReference(plumbing.HEAD, name))
			}
			opts.Create, opts.Hash = true, head.Hash()
		} else if rem, err := r.Reference(plumbing.NewRemoteReferenceName("origin", branch), true); err == nil {
			opts.Create, opts.Hash = true, rem.Hash()
			defer setTracking(r, branch)
		} else {
			return gitErr("There is no branch named " + branch + ".")
		}
	} else if create {
		return gitErr("A branch named " + branch + " already exists.")
	}
	if err := w.Checkout(opts); err != nil {
		return friendly(err)
	}
	return nil
}

func setTracking(r *git.Repository, branch string) {
	cfg, err := r.Config()
	if err != nil {
		return
	}
	cfg.Branches[branch] = &config.Branch{Name: branch, Remote: "origin", Merge: plumbing.NewBranchReferenceName(branch)}
	_ = r.SetConfig(cfg)
}

// ---- the Git app: clone, pull, push, publish ----------------------------------------------------------

func (g *gitOps) clone(ctx context.Context, repo, project string) error {
	if !g.link.available() {
		return errNoLink
	}
	if !validName(repo) || strings.HasPrefix(repo, ".") {
		return errBadPath
	}
	if project == "" {
		project = repo
	}
	if !validName(project) || strings.HasPrefix(project, ".") {
		return errBadPath
	}
	if g.ws.exists(project) {
		return gitErr("A project named " + project + " already exists.")
	}
	dir := filepath.Join(g.dir, project)
	st := filesystem.NewStorage(osfs.New(filepath.Join(dir, ".git"), osfs.WithBoundOS()), cache.NewObjectLRUDefault())
	_, err := git.CloneContext(ctx, st, osfs.New(dir, osfs.WithBoundOS()), &git.CloneOptions{URL: repoURL(repo)})
	if errors.Is(err, transport.ErrEmptyRemoteRepository) {
		// An empty repository: keep the local one go-git started (or make
		// it), on main, pushing to the Git app.
		wt := osfs.New(dir, osfs.WithBoundOS())
		r, ierr := git.Open(st, wt)
		if ierr != nil {
			r, ierr = git.Init(st, wt)
		}
		if ierr == nil {
			ierr = r.Storer.SetReference(plumbing.NewSymbolicReference(plumbing.HEAD, plumbing.NewBranchReferenceName("main")))
		}
		if ierr == nil {
			if _, e := r.Remote("origin"); e != nil {
				_, ierr = r.CreateRemote(&config.RemoteConfig{Name: "origin", URLs: []string{repoURL(repo)}})
			}
		}
		err = ierr
	}
	if err != nil {
		_ = os.RemoveAll(dir)
		return friendly(err)
	}
	return nil
}

func (g *gitOps) init(project string) error {
	dir := filepath.Join(g.dir, project)
	if !g.ws.exists(project) {
		return os.ErrNotExist
	}
	if _, err := g.open(project); err == nil {
		return gitErr("This project is already a Git repository.")
	}
	st := filesystem.NewStorage(osfs.New(filepath.Join(dir, ".git"), osfs.WithBoundOS()), cache.NewObjectLRUDefault())
	r, err := git.Init(st, osfs.New(dir, osfs.WithBoundOS()))
	if err != nil {
		return err
	}
	return r.Storer.SetReference(plumbing.NewSymbolicReference(plumbing.HEAD, plumbing.NewBranchReferenceName("main")))
}

func (g *gitOps) pull(ctx context.Context, project string) error {
	r, branch, err := g.remoteBranch(project)
	if err != nil {
		return err
	}
	w, err := r.Worktree()
	if err != nil {
		return err
	}
	err = w.PullContext(ctx, &git.PullOptions{RemoteName: "origin", ReferenceName: plumbing.NewBranchReferenceName(branch), SingleBranch: true})
	if errors.Is(err, git.NoErrAlreadyUpToDate) {
		return nil
	}
	if err == nil {
		setTracking(r, branch)
		// Refresh the other remote branches too, for the branch picker.
		_ = r.FetchContext(ctx, &git.FetchOptions{RemoteName: "origin"})
	}
	return friendly(err)
}

func (g *gitOps) push(ctx context.Context, project string) error {
	r, branch, err := g.remoteBranch(project)
	if err != nil {
		return err
	}
	if _, err := r.Head(); err != nil {
		return gitErr("Commit something before pushing.")
	}
	spec := config.RefSpec("refs/heads/" + branch + ":refs/heads/" + branch)
	err = r.PushContext(ctx, &git.PushOptions{RemoteName: "origin", RefSpecs: []config.RefSpec{spec}})
	if err == nil || errors.Is(err, git.NoErrAlreadyUpToDate) {
		setTracking(r, branch)
		_ = r.FetchContext(ctx, &git.FetchOptions{RemoteName: "origin"})
		return nil
	}
	return friendly(err)
}

// publish creates a repository in the Git app, makes it the project's
// origin and pushes the current branch.
func (g *gitOps) publish(ctx context.Context, project, repo string) error {
	if !validName(repo) || strings.HasPrefix(repo, ".") {
		return gitErr("That is not a valid repository name.")
	}
	r, err := g.open(project)
	if err != nil {
		return err
	}
	if _, err := r.Remote("origin"); err == nil {
		return gitErr("This project already has a remote.")
	}
	if err := g.link.create(ctx, repo, ""); err != nil {
		return err
	}
	if _, err := r.CreateRemote(&config.RemoteConfig{Name: "origin", URLs: []string{repoURL(repo)}}); err != nil {
		return err
	}
	if _, err := r.Head(); err != nil {
		return nil // nothing committed yet: pushing comes later
	}
	return g.push(ctx, project)
}

func (g *gitOps) remoteBranch(project string) (*git.Repository, string, error) {
	if !g.link.available() {
		return nil, "", errNoLink
	}
	r, err := g.open(project)
	if err != nil {
		return nil, "", err
	}
	rem, err := r.Remote("origin")
	if err != nil {
		return nil, "", gitErr("This project is not connected to a Git app repository. Publish it first.")
	}
	if _, ok := repoFromURL(rem.Config().URLs[0]); !ok {
		return nil, "", gitErr("This project's remote is not a Git app repository.")
	}
	ref, err := r.Storer.Reference(plumbing.HEAD)
	if err != nil || ref.Type() != plumbing.SymbolicReference {
		return nil, "", gitErr("Check out a branch first.")
	}
	return r, ref.Target().Short(), nil
}

// friendly turns go-git errors into sentences.
func friendly(err error) error {
	if err == nil {
		return nil
	}
	switch {
	case errors.Is(err, git.ErrNonFastForwardUpdate), strings.Contains(err.Error(), "non-fast-forward"):
		return gitErr("Your branch and the Git app's have both changed. Pull is fast-forward only here; push your work to a new branch, or discard local commits.")
	case errors.Is(err, git.ErrUnstagedChanges), strings.Contains(err.Error(), "worktree contains unstaged changes"):
		return gitErr("Commit or discard your changes first.")
	case errors.Is(err, transport.ErrRepositoryNotFound):
		return gitErr("The Git app has no such repository.")
	case errors.Is(err, plumbing.ErrReferenceNotFound):
		return gitErr("The Git app does not have this branch yet. Push it first.")
	case strings.Contains(err.Error(), "connect:"), strings.Contains(err.Error(), "dial unix"):
		return errNoLink
	}
	return err
}

// ---- HTTP ---------------------------------------------------------------------------------------------

func jsonDecode(r io.Reader, v any) error { return json.NewDecoder(io.LimitReader(r, 1<<20)).Decode(v) }

func (a *app) gitRoutes(mux *http.ServeMux) {
	type req struct {
		Project string   `json:"project"`
		Paths   []string `json:"paths"`
		All     bool     `json:"all"`
		Message string   `json:"message"`
		Name    string   `json:"name"`
		Email   string   `json:"email"`
		Branch  string   `json:"branch"`
		Create  bool     `json:"create"`
		Repo    string   `json:"repo"`
	}
	g := a.git
	// post wraps a JSON POST that changes the repository.
	post := func(fn func(r *http.Request, q req) (any, error)) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			var q req
			if !readJSON(w, r, &q) {
				return
			}
			if q.Project != "" {
				p, err := projectOf(q.Project)
				if err != nil {
					fail(w, err)
					return
				}
				q.Project = p
			}
			g.mu.Lock()
			out, err := fn(r, q)
			g.mu.Unlock()
			if err != nil {
				fail(w, err)
				return
			}
			if out == nil {
				out = map[string]string{}
			}
			writeJSON(w, http.StatusOK, out)
		}
	}
	project := func(w http.ResponseWriter, r *http.Request) (string, bool) {
		p, err := projectOf(r.URL.Query().Get("project"))
		if err != nil {
			fail(w, err)
			return "", false
		}
		return p, true
	}
	mux.HandleFunc("GET /api/git/status", func(w http.ResponseWriter, r *http.Request) {
		p, ok := project(w, r)
		if !ok {
			return
		}
		g.mu.Lock()
		st, err := g.status(p)
		g.mu.Unlock()
		if err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, http.StatusOK, st)
	})
	mux.HandleFunc("GET /api/git/log", func(w http.ResponseWriter, r *http.Request) {
		p, ok := project(w, r)
		if !ok {
			return
		}
		g.mu.Lock()
		out, err := g.log(p, 100)
		g.mu.Unlock()
		if err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, http.StatusOK, out)
	})
	mux.HandleFunc("GET /api/git/show", func(w http.ResponseWriter, r *http.Request) {
		p, ok := project(w, r)
		if !ok {
			return
		}
		g.mu.Lock()
		content, err := g.show(p, r.URL.Query().Get("path"), r.URL.Query().Get("ref"))
		g.mu.Unlock()
		if err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"content": content})
	})
	mux.HandleFunc("GET /api/git/branches", func(w http.ResponseWriter, r *http.Request) {
		p, ok := project(w, r)
		if !ok {
			return
		}
		g.mu.Lock()
		out, err := g.branches(p)
		g.mu.Unlock()
		if err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, http.StatusOK, out)
	})
	mux.HandleFunc("GET /api/git/repos", func(w http.ResponseWriter, r *http.Request) {
		out, err := g.link.repos(r.Context())
		if err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, http.StatusOK, out)
	})
	mux.HandleFunc("POST /api/git/init", post(func(_ *http.Request, q req) (any, error) { return nil, g.init(q.Project) }))
	mux.HandleFunc("POST /api/git/stage", post(func(_ *http.Request, q req) (any, error) {
		if q.All {
			q.Paths = nil
		} else if len(q.Paths) == 0 {
			return nil, nil
		}
		return nil, g.stage(q.Project, q.Paths)
	}))
	mux.HandleFunc("POST /api/git/unstage", post(func(_ *http.Request, q req) (any, error) {
		if q.All {
			q.Paths = nil
		} else if len(q.Paths) == 0 {
			return nil, nil
		}
		return nil, g.unstage(q.Project, q.Paths)
	}))
	mux.HandleFunc("POST /api/git/discard", post(func(_ *http.Request, q req) (any, error) { return nil, g.discard(q.Project, q.Paths) }))
	mux.HandleFunc("POST /api/git/commit", post(func(r *http.Request, q req) (any, error) {
		who := signature{Name: strings.TrimSpace(q.Name), Email: strings.TrimSpace(q.Email)}
		user := r.Header.Get("X-Platform-Username")
		if user == "" {
			user = "owner"
		}
		if who.Name == "" {
			who.Name = user
		}
		if who.Email == "" {
			who.Email = user + "@uc-1.local"
		}
		h, err := g.commit(q.Project, q.Message, q.All, who)
		return map[string]string{"hash": h}, err
	}))
	mux.HandleFunc("POST /api/git/checkout", post(func(_ *http.Request, q req) (any, error) { return nil, g.checkout(q.Project, q.Branch, q.Create) }))
	mux.HandleFunc("POST /api/git/clone", post(func(r *http.Request, q req) (any, error) {
		return map[string]string{"project": firstNonEmpty(q.Project, q.Repo)}, g.clone(r.Context(), q.Repo, q.Project)
	}))
	mux.HandleFunc("POST /api/git/pull", post(func(r *http.Request, q req) (any, error) { return nil, g.pull(r.Context(), q.Project) }))
	mux.HandleFunc("POST /api/git/push", post(func(r *http.Request, q req) (any, error) { return nil, g.push(r.Context(), q.Project) }))
	mux.HandleFunc("POST /api/git/publish", post(func(r *http.Request, q req) (any, error) { return nil, g.publish(r.Context(), q.Project, q.Repo) }))
}

func firstNonEmpty(s ...string) string {
	for _, v := range s {
		if v != "" {
			return v
		}
	}
	return ""
}
