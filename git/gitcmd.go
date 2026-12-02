package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// gitRunner runs the git binary with a fixed, minimal environment. Every
// call passes arguments as an argv list, never through a shell, and every
// user-supplied revision goes after --end-of-options.
type gitRunner struct {
	bin  string
	home string // HOME with the device-sized global config
}

func newGitRunner(state string) (*gitRunner, error) {
	bin, err := exec.LookPath("git")
	if err != nil {
		return nil, errors.New("git is not installed")
	}
	home := filepath.Join(state, "home")
	if err := os.MkdirAll(home, 0o700); err != nil {
		return nil, err
	}
	// Keep git inside a 512 MB device's budget: one pack thread and small
	// pack windows. These settings trade speed for a predictable ceiling.
	cfg := `[core]
	packedGitLimit = 64m
	packedGitWindowSize = 16m
	bigFileThreshold = 8m
[pack]
	threads = 1
	windowMemory = 32m
	deltaCacheSize = 16m
[gc]
	auto = 0
[init]
	defaultBranch = main
[safe]
	directory = *
[receive]
	denyNonFastForwards = false
	fsckObjects = true
[uploadpack]
	allowFilter = true
`
	if err := os.WriteFile(filepath.Join(home, ".gitconfig"), []byte(cfg), 0o600); err != nil {
		return nil, err
	}
	return &gitRunner{bin: bin, home: home}, nil
}

func (g *gitRunner) env() []string {
	return []string{
		"HOME=" + g.home,
		"PATH=/usr/bin:/bin:/usr/libexec/git-core",
		"GIT_CONFIG_NOSYSTEM=1",
		"GIT_TERMINAL_PROMPT=0",
		"GIT_ALLOW_PROTOCOL=https:http:git",
		"LANG=C.UTF-8",
	}
}

// run executes git in dir and returns stdout, capped at limit bytes.
func (g *gitRunner) run(ctx context.Context, dir string, limit int, args ...string) ([]byte, error) {
	if ctx == nil {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
	}
	cmd := exec.CommandContext(ctx, g.bin, args...)
	cmd.Dir = dir
	cmd.Env = g.env()
	var stderr bytes.Buffer
	cmd.Stderr = &limitedBuffer{buf: &stderr, max: 8 << 10}
	out := &limitedBuffer{buf: &bytes.Buffer{}, max: limit}
	cmd.Stdout = out
	err := cmd.Run()
	if err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg == "" {
			msg = err.Error()
		}
		return out.buf.Bytes(), fmt.Errorf("git %s: %s", args[0], msg)
	}
	return out.buf.Bytes(), nil
}

// stream runs git and copies its stdout to w.
func (g *gitRunner) stream(ctx context.Context, dir string, w io.Writer, args ...string) error {
	cmd := exec.CommandContext(ctx, g.bin, args...)
	cmd.Dir = dir
	cmd.Env = g.env()
	cmd.Stdout = w
	return cmd.Run()
}

type limitedBuffer struct {
	buf       *bytes.Buffer
	max       int
	Truncated bool
}

func (l *limitedBuffer) Write(p []byte) (int, error) {
	room := l.max - l.buf.Len()
	if room <= 0 {
		l.Truncated = true
		return len(p), nil
	}
	if len(p) > room {
		l.buf.Write(p[:room])
		l.Truncated = true
		return len(p), nil
	}
	return l.buf.Write(p)
}

var repoName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$`)

func validRepoName(name string) bool {
	return repoName.MatchString(name) && !strings.HasSuffix(name, ".git") && !strings.Contains(name, "..")
}

// cleanPath checks a path inside a repository tree.
func cleanPath(p string) (string, bool) {
	p = strings.Trim(p, "/")
	if p == "" {
		return "", true
	}
	for _, part := range strings.Split(p, "/") {
		if part == "" || part == "." || part == ".." {
			return "", false
		}
	}
	if strings.ContainsAny(p, "\x00\n") {
		return "", false
	}
	return p, true
}

// resolve turns a user-supplied revision into a commit id.
func (g *gitRunner) resolve(dir, rev string) (string, error) {
	if rev == "" {
		rev = "HEAD"
	}
	if strings.HasPrefix(rev, "-") || strings.ContainsAny(rev, "\x00\n :") {
		return "", errors.New("not a valid revision")
	}
	out, err := g.run(nil, dir, 1<<10, "rev-parse", "--verify", "--quiet", "--end-of-options", rev+"^{commit}")
	if err != nil {
		return "", errors.New("no such branch, tag or commit")
	}
	return strings.TrimSpace(string(out)), nil
}

type treeEntry struct {
	Mode string
	Type string
	Name string
	Path string
	Size string
}

func (g *gitRunner) tree(dir, commit, path string) ([]treeEntry, error) {
	spec := commit
	if path != "" {
		spec = commit + ":" + path
	}
	out, err := g.run(nil, dir, 4<<20, "ls-tree", "-z", "-l", "--end-of-options", spec)
	if err != nil {
		return nil, err
	}
	var dirs, files []treeEntry
	for _, rec := range strings.Split(string(out), "\x00") {
		if rec == "" {
			continue
		}
		meta, name, ok := strings.Cut(rec, "\t")
		if !ok {
			continue
		}
		f := strings.Fields(meta)
		if len(f) < 4 {
			continue
		}
		e := treeEntry{Mode: f[0], Type: f[1], Name: name, Size: f[3]}
		if path == "" {
			e.Path = name
		} else {
			e.Path = path + "/" + name
		}
		if e.Type == "tree" {
			dirs = append(dirs, e)
		} else {
			files = append(files, e)
		}
	}
	return append(dirs, files...), nil
}

type commitInfo struct {
	ID      string
	Short   string
	Author  string
	Email   string
	When    time.Time
	Subject string
}

const logFormat = "%H%x1f%an%x1f%ae%x1f%at%x1f%s%x1e"

func parseLog(out []byte) []commitInfo {
	var list []commitInfo
	for _, rec := range strings.Split(string(out), "\x1e") {
		rec = strings.TrimLeft(rec, "\n")
		f := strings.Split(rec, "\x1f")
		if len(f) != 5 {
			continue
		}
		ts, _ := strconv.ParseInt(f[3], 10, 64)
		list = append(list, commitInfo{ID: f[0], Short: f[0][:min(10, len(f[0]))], Author: f[1], Email: f[2], When: time.Unix(ts, 0), Subject: f[4]})
	}
	return list
}

func (g *gitRunner) log(dir, commit, path string, skip, n int) ([]commitInfo, error) {
	args := []string{"log", "--format=" + logFormat, "-n", strconv.Itoa(n), "--skip", strconv.Itoa(skip), "--end-of-options", commit, "--"}
	if path != "" {
		args = append(args, path)
	}
	out, err := g.run(nil, dir, 1<<20, args...)
	if err != nil {
		return nil, err
	}
	return parseLog(out), nil
}

func (g *gitRunner) refs(dir, kind string) []string {
	out, err := g.run(nil, dir, 1<<20, "for-each-ref", "--format=%(refname:short)", "--sort=-committerdate", "refs/"+kind+"/")
	if err != nil {
		return nil
	}
	var list []string
	for _, l := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		if l != "" {
			list = append(list, l)
		}
	}
	return list
}

func (g *gitRunner) headBranch(dir string) string {
	out, err := g.run(nil, dir, 1<<10, "symbolic-ref", "--quiet", "--short", "HEAD")
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}
