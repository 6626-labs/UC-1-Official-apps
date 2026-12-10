package main

import (
	"archive/zip"
	"bytes"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// binarySTL builds a binary STL with one triangle per entry of tris.
func binarySTL(tris [][9]float32) []byte {
	var b bytes.Buffer
	b.Write(make([]byte, 80))
	binary.Write(&b, binary.LittleEndian, uint32(len(tris)))
	for _, t := range tris {
		binary.Write(&b, binary.LittleEndian, [3]float32{0, 0, 1})
		binary.Write(&b, binary.LittleEndian, t)
		b.Write([]byte{0, 0})
	}
	return b.Bytes()
}

func asciiSTL(n int) []byte {
	var b strings.Builder
	b.WriteString("solid part\n")
	for i := 0; i < n; i++ {
		b.WriteString("facet normal 0 0 1\nouter loop\n")
		b.WriteString("vertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\n")
		b.WriteString("endloop\nendfacet\n")
	}
	b.WriteString("endsolid part\n")
	return []byte(b.String())
}

func threeMF(t *testing.T) []byte {
	t.Helper()
	var b bytes.Buffer
	zw := zip.NewWriter(&b)
	w, err := zw.Create("3D/3dmodel.model")
	if err != nil {
		t.Fatal(err)
	}
	io.WriteString(w, `<model unit="millimeter"><resources><object id="1" type="model"><mesh>`+
		`<vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices>`+
		`<triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object></resources>`+
		`<build><item objectid="1"/></build></model>`)
	zw.Close()
	return b.Bytes()
}

func TestSniffModel(t *testing.T) {
	dir := t.TempDir()
	write := func(name string, data []byte) (string, int64) {
		p := filepath.Join(dir, name)
		if err := os.WriteFile(p, data, 0o600); err != nil {
			t.Fatal(err)
		}
		return p, int64(len(data))
	}
	bin := binarySTL([][9]float32{{0, 0, 0, 1, 0, 0, 0, 1, 0}})
	if p, n := write("a.stl", bin); true {
		if kind, ok := sniffModel(p, n); !ok || kind != "stl" {
			t.Fatalf("binary STL: %q %v", kind, ok)
		}
	}
	if p, n := write("b.stl", asciiSTL(2)); true {
		if kind, ok := sniffModel(p, n); !ok || kind != "stl" {
			t.Fatalf("ASCII STL: %q %v", kind, ok)
		}
	}
	if p, n := write("c.3mf", threeMF(t)); true {
		if kind, ok := sniffModel(p, n); !ok || kind != "3mf" {
			t.Fatalf("3MF: %q %v", kind, ok)
		}
	}
	if p, n := write("d.stl", []byte("hello, this is a photo of a cat")); true {
		if _, ok := sniffModel(p, n); ok {
			t.Fatal("text accepted as a model")
		}
	}
	// A binary header whose count does not match the length is not STL.
	bad := binarySTL([][9]float32{{}})
	bad = bad[:len(bad)-3]
	if p, n := write("e.stl", bad); true {
		if _, ok := sniffModel(p, n); ok {
			t.Fatal("truncated STL accepted")
		}
	}
}

func TestKindOf(t *testing.T) {
	for name, want := range map[string]string{"a.STL": "stl", "b.3mf": "3mf", "c.step": "", "d": ""} {
		if got := kindOf(name); got != want {
			t.Errorf("kindOf(%q) = %q, want %q", name, got, want)
		}
	}
}

func TestSafeBack(t *testing.T) {
	ok := []string{"./", "trash", "./?folder=" + strings.Repeat("a", 16), "view?id=" + strings.Repeat("b", 16)}
	for _, s := range ok {
		if safeBack(s) != s {
			t.Errorf("safeBack(%q) refused", s)
		}
	}
	for _, s := range []string{"https://example.com", "//evil", "view?id=../x", "./?folder=x"} {
		if safeBack(s) != "./" {
			t.Errorf("safeBack(%q) = %q, want ./", s, safeBack(s))
		}
	}
}

func TestSortOrder(t *testing.T) {
	st, _ := openStore(t.TempDir())
	l, _ := st.lib("alice")
	for i, n := range []string{"b.stl", "a.stl", "c.stl"} {
		id := fmt.Sprintf("%016d", i)
		l.items[id] = &item{ID: id, Name: n, Size: int64(10 - i), Added: fmt.Sprintf("2026-01-0%dT00:00:00Z", i+1)}
	}
	names := func(list []*item) string {
		var out []string
		for _, it := range list {
			out = append(out, it.Name)
		}
		return strings.Join(out, " ")
	}
	if got := names(l.listItems(false, "", "", sortFor("name"))); got != "a.stl b.stl c.stl" {
		t.Fatalf("name asc: %s", got)
	}
	if got := names(l.listItems(false, "", "", sortFor("name-desc"))); got != "c.stl b.stl a.stl" {
		t.Fatalf("name desc: %s", got)
	}
	if got := names(l.listItems(false, "", "", sortFor("newest"))); got != "c.stl a.stl b.stl" {
		t.Fatalf("newest: %s", got)
	}
	if got := names(l.listItems(false, "", "", sortFor("largest"))); got != "b.stl a.stl c.stl" {
		t.Fatalf("largest: %s", got)
	}
}

func TestLibraryPersists(t *testing.T) {
	root := t.TempDir()
	st, _ := openStore(root)
	l, _ := st.lib("alice")
	f, err := l.addFolder("Brackets")
	if err != nil {
		t.Fatal(err)
	}
	id := strings.Repeat("c", 16)
	it := &item{ID: id, Name: "bracket.stl", Kind: "stl", SHA256: "x", Folder: f.ID, Info: &info{Triangles: 2, Size: [3]float64{1, 2, 3}}}
	l.items[id] = it
	l.bySHA["x"] = id
	if err := l.save(it); err != nil {
		t.Fatal(err)
	}
	st2, _ := openStore(root)
	l2, err := st2.lib("alice")
	if err != nil {
		t.Fatal(err)
	}
	got, ok := l2.cloneItem(id)
	if !ok || got.Name != "bracket.stl" || got.Folder != f.ID || got.Info == nil || got.Info.Size[2] != 3 {
		t.Fatalf("reloaded item: %+v", got)
	}
	if len(l2.folderList()) != 1 {
		t.Fatal("folder not reloaded")
	}
}

// importModel runs the whole import over HTTP: start, part, info, thumb, finish.
func importModel(t *testing.T, h http.Handler, user, name string, data []byte, info string) (int, string) {
	t.Helper()
	do := func(method, path, body string, raw []byte) (int, string) {
		var rd io.Reader = strings.NewReader(body)
		if raw != nil {
			rd = bytes.NewReader(raw)
		}
		req := httptest.NewRequest(method, path, rd)
		req.Header.Set("X-Platform-User-Id", user)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		out, _ := io.ReadAll(rec.Body)
		return rec.Code, string(out)
	}
	code, out := do(http.MethodPost, "/api/uploads", fmt.Sprintf(`{"name":%q,"size":%d}`, name, len(data)), nil)
	if code != http.StatusCreated {
		return code, out
	}
	var u struct{ ID string }
	json.Unmarshal([]byte(out), &u)
	if code, out = do(http.MethodPut, "/api/uploads/"+u.ID+"?offset=0", "", data); code != http.StatusOK {
		return code, out
	}
	if code, out = do(http.MethodPut, "/api/uploads/"+u.ID+"/info", info, nil); code != http.StatusNoContent {
		return code, out
	}
	jpeg := append([]byte{0xff, 0xd8, 0xff}, []byte("thumb")...)
	do(http.MethodPut, "/api/uploads/"+u.ID+"/thumb", "", jpeg)
	return do(http.MethodPost, "/api/uploads/"+u.ID+"/finish", "", nil)
}

const goodInfo = `{"format":"STL, binary","triangles":1,"vertices":3,"size":[1,1,0],"volume":0,"area":0.5,"unitsFromFile":false}`

func TestImportFlow(t *testing.T) {
	st, _ := openStore(t.TempDir())
	h := (&app{store: st}).handler()
	bin := binarySTL([][9]float32{{0, 0, 0, 1, 0, 0, 0, 1, 0}})

	code, out := importModel(t, h, "alice", "bracket.stl", bin, goodInfo)
	if code != http.StatusOK {
		t.Fatalf("import: %d %s", code, out)
	}
	var res struct{ ID string }
	json.Unmarshal([]byte(out), &res)

	// The same file again is recognised as a duplicate.
	code, out = importModel(t, h, "alice", "copy.stl", bin, goodInfo)
	if code != http.StatusOK || !strings.Contains(out, `"duplicate":true`) {
		t.Fatalf("duplicate: %d %s", code, out)
	}

	// The library lists it, with its measured size.
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	req.Header.Set("X-Platform-User-Id", "alice")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "bracket.stl") || !strings.Contains(rec.Body.String(), "1.0 × 1.0 × 0.0 mm") {
		t.Fatalf("library page: %d", rec.Code)
	}

	// The original comes back byte for byte.
	req = httptest.NewRequest(http.MethodGet, "/media/"+res.ID, nil)
	req.Header.Set("X-Platform-User-Id", "alice")
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if !bytes.Equal(rec.Body.Bytes(), bin) {
		t.Fatal("media is not the original file")
	}

	// Another person cannot see it.
	req = httptest.NewRequest(http.MethodGet, "/media/"+res.ID, nil)
	req.Header.Set("X-Platform-User-Id", "bob")
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("other user sees the model: %d", rec.Code)
	}
}

func TestRejectsNonModels(t *testing.T) {
	st, _ := openStore(t.TempDir())
	h := (&app{store: st}).handler()
	if code, _ := importModel(t, h, "alice", "notes.txt", []byte("hi"), goodInfo); code != http.StatusUnsupportedMediaType {
		t.Fatalf("txt name: %d", code)
	}
	fake := []byte("this is not a model at all, really not")
	code, out := importModel(t, h, "alice", "fake.stl", fake, goodInfo)
	if code != http.StatusUnsupportedMediaType || !strings.Contains(out, "not a valid STL or 3MF") {
		t.Fatalf("fake STL: %d %s", code, out)
	}
}

func TestInfoIsChecked(t *testing.T) {
	st, _ := openStore(t.TempDir())
	h := (&app{store: st}).handler()
	bin := binarySTL([][9]float32{{0, 0, 0, 1, 0, 0, 0, 1, 0}})
	for _, bad := range []string{
		`{"format":"x","triangles":0,"vertices":0,"size":[1,1,1],"volume":0,"area":0}`,
		`{"format":"x","triangles":1,"vertices":3,"size":[-1,1,1],"volume":0,"area":0}`,
		`{"format":"x","triangles":1,"vertices":3,"size":[1,1,1],"volume":2e9,"area":0}`,
		`not json`,
	} {
		if code, _ := importModel(t, h, "alice", "a.stl", bin, bad); code == http.StatusOK {
			t.Fatalf("accepted bad measurements: %s", bad)
		}
	}
}

func TestTrashAndRestore(t *testing.T) {
	st, _ := openStore(t.TempDir())
	h := (&app{store: st}).handler()
	bin := binarySTL([][9]float32{{0, 0, 0, 1, 0, 0, 0, 1, 0}})
	_, out := importModel(t, h, "alice", "a.stl", bin, goodInfo)
	var res struct{ ID string }
	json.Unmarshal([]byte(out), &res)

	post := func(path, body string) int {
		req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
		req.Header.Set("X-Platform-User-Id", "alice")
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec.Code
	}
	if c := post("/delete", "ids="+res.ID+"&back=./"); c != http.StatusSeeOther {
		t.Fatalf("delete: %d", c)
	}
	l, _ := st.lib("alice")
	if it, _ := l.cloneItem(res.ID); it.Deleted == "" {
		t.Fatal("not moved to trash")
	}
	if c := post("/restore", "ids="+res.ID); c != http.StatusSeeOther {
		t.Fatalf("restore: %d", c)
	}
	if it, _ := l.cloneItem(res.ID); it.Deleted != "" {
		t.Fatal("still in trash after restore")
	}
	post("/delete", "ids="+res.ID+"&back=./")
	post("/purge", "ids="+res.ID)
	if _, ok := l.cloneItem(res.ID); ok {
		t.Fatal("purge did not remove it")
	}
}

func TestFoldersAndRename(t *testing.T) {
	st, _ := openStore(t.TempDir())
	h := (&app{store: st}).handler()
	bin := binarySTL([][9]float32{{0, 0, 0, 1, 0, 0, 0, 1, 0}})
	_, out := importModel(t, h, "alice", "a.stl", bin, goodInfo)
	var res struct{ ID string }
	json.Unmarshal([]byte(out), &res)

	req := httptest.NewRequest(http.MethodPost, "/folders", strings.NewReader("name=Printer+parts"))
	req.Header.Set("X-Platform-User-Id", "alice")
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	loc := rec.Header().Get("Location")
	if rec.Code != http.StatusSeeOther || !strings.HasPrefix(loc, "/?folder=") {
		t.Fatalf("create folder: %d %s", rec.Code, loc)
	}
	folderID := strings.TrimSuffix(strings.TrimPrefix(loc, "/?folder="), "&m=folder-created")

	post := func(path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
		req.Header.Set("X-Platform-User-Id", "alice")
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec
	}
	if r := post("/move", "ids="+res.ID+"&folder="+folderID+"&back=./"); r.Code != http.StatusSeeOther {
		t.Fatalf("move: %d", r.Code)
	}
	l, _ := st.lib("alice")
	if it, _ := l.cloneItem(res.ID); it.Folder != folderID {
		t.Fatal("model not moved into folder")
	}
	if r := post("/rename", "id="+res.ID+"&name=gear.stl"); r.Code != http.StatusSeeOther {
		t.Fatalf("rename: %d", r.Code)
	}
	if it, _ := l.cloneItem(res.ID); it.Name != "gear.stl" {
		t.Fatalf("rename: %q", it.Name)
	}
	if r := post("/folders/delete", "folder="+folderID); r.Code != http.StatusSeeOther {
		t.Fatalf("delete folder: %d", r.Code)
	}
	if it, _ := l.cloneItem(res.ID); it.Folder != "" {
		t.Fatal("deleting a folder should leave its models unfiled")
	}
}

func TestViewerPage(t *testing.T) {
	st, _ := openStore(t.TempDir())
	h := (&app{store: st}).handler()
	bin := binarySTL([][9]float32{{0, 0, 0, 1, 0, 0, 0, 1, 0}})
	_, out := importModel(t, h, "alice", "bracket.stl", bin, goodInfo)
	var res struct{ ID string }
	json.Unmarshal([]byte(out), &res)

	req := httptest.NewRequest(http.MethodGet, "/view?id="+res.ID, nil)
	req.Header.Set("X-Platform-User-Id", "alice")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	body := rec.Body.String()
	if rec.Code != http.StatusOK || !strings.Contains(body, `id="model"`) || !strings.Contains(body, "static/app.js") {
		t.Fatalf("viewer: %d", rec.Code)
	}
	if strings.Contains(body, "<script>") || strings.Contains(body, "<h1") {
		t.Fatal("viewer page has an inline script or a page title")
	}

	req = httptest.NewRequest(http.MethodGet, "/view?id="+strings.Repeat("z", 16), nil)
	req.Header.Set("X-Platform-User-Id", "alice")
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("unknown model: %d", rec.Code)
	}
}

func TestAttachmentIsSafe(t *testing.T) {
	got := attachment("a\"b\\cé.stl")
	if strings.ContainsAny(got[len(`attachment; filename="`):len(got)-1], "\"\\") || strings.ContainsRune(got, 0xe9) {
		t.Fatalf("unsafe header: %q", got)
	}
}
