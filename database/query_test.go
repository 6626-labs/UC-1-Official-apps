package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func queryDB(t *testing.T) *reader {
	t.Helper()
	return openTest(t, makeDB(t, filepath.Join(t.TempDir(), "q.db"),
		"CREATE TABLE t(id INTEGER PRIMARY KEY, name TEXT, v REAL, b BLOB)",
		"INSERT INTO t VALUES(1, 'Ann', 1.5, x'0102'), (2, '=1+1', NULL, NULL), (3, 'o''brien', -2, x'')",
	))
}

func run(t *testing.T, rd *reader, sql string) (*queryRes, error) {
	t.Helper()
	var res *queryRes
	err := rd.guarded(context.Background(), func() error {
		var e error
		res, e = rd.runQuery(context.Background(), sql, false)
		return e
	})
	return res, err
}

func TestOneStatementAndReadOnly(t *testing.T) {
	rd := queryDB(t)
	for _, ok := range []string{"SELECT 1", "SELECT 1;", "  select name from t where id = 2 ;  ", "WITH c AS (SELECT 1 AS x) SELECT x FROM c", "SELECT 1 -- note"} {
		if _, err := run(t, rd, ok); err != nil {
			t.Errorf("%q: %v", ok, err)
		}
	}
	for _, bad := range []string{"SELECT 1; SELECT 2", "SELECT 1;\n-- x"} {
		if _, err := run(t, rd, bad); err != errOneStatement {
			t.Errorf("%q: %v", bad, err)
		}
	}
	for _, bad := range []string{
		"INSERT INTO t(id) VALUES(9)",
		"DELETE FROM t",
		"UPDATE t SET name = 'x'",
		"DROP TABLE t",
		"ATTACH '/etc/passwd' AS x",
		"VACUUM INTO '/tmp/x.db'",
		"PRAGMA journal_mode=WAL",
	} {
		_, err := run(t, rd, bad)
		if err == nil {
			t.Fatalf("allowed: %s", bad)
		}
		if msg := queryFailure(err, bad).Message; !strings.Contains(msg, "only reads") && !strings.Contains(msg, "one statement") {
			t.Errorf("%s: unclear message %q", bad, msg)
		}
	}
	if res, err := run(t, rd, "SELECT count(*) FROM t"); err != nil || res.Rows[0][0].([]any)[1] != "3" {
		t.Fatalf("after refusals the data is intact: %v", err)
	}
}

func TestQueryErrorPosition(t *testing.T) {
	rd := queryDB(t)
	text := "SELECT id,\n  nmae\nFROM t"
	_, err := run(t, rd, text)
	if err == nil {
		t.Fatal("expected an error")
	}
	got := queryFailure(err, text)
	if got.Line != 2 || got.Column != 3 {
		t.Errorf("position %+v", got)
	}
	if strings.Contains(got.Message, "<") {
		t.Errorf("message %q", got.Message)
	}
}

func TestQueryCellsAndCap(t *testing.T) {
	rd := queryDB(t)
	res, err := run(t, rd, "SELECT id, name, v, b, NULL FROM t ORDER BY id")
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(res.Rows)
	want := `[[["i","1"],["t","Ann"],["r","1.5"],["b","0102",2,""],["n"]],[["i","2"],["t","=1+1"],["n"],["n"],["n"]],[["i","3"],["t","o'brien"],["r","-2"],["b","",0,""],["n"]]]`
	if string(raw) != want {
		t.Errorf("cells:\n%s\nwant\n%s", raw, want)
	}
	long, err := run(t, rd, "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c WHERE x < 1500) SELECT x FROM c")
	if err != nil {
		t.Fatal(err)
	}
	if len(long.Rows) != resultRows || !long.More {
		t.Errorf("row cap: %d rows, more=%v", len(long.Rows), long.More)
	}
}

func TestExportFormats(t *testing.T) {
	rd := queryDB(t)
	export := func(format string, formulaSafe bool) string {
		t.Helper()
		var buf bytes.Buffer
		req := exportReq{Source: "query", SQL: "SELECT id, name, v, b FROM t ORDER BY id", Format: format, FormulaSafe: formulaSafe}
		err := rd.guarded(context.Background(), func() error {
			rows, cols, table, err := openExport(context.Background(), rd, req)
			if err != nil {
				return err
			}
			defer rows.Close()
			return streamExport(&buf, rows, cols, req, table)
		})
		if err != nil {
			t.Fatal(err)
		}
		return buf.String()
	}
	csvOut := export("csv", true)
	if !strings.Contains(csvOut, "2,'=1+1,,\n") {
		t.Errorf("formula guard missing:\n%s", csvOut)
	}
	if !strings.Contains(export("csv", false), "2,=1+1,,") {
		t.Error("guard should be optional")
	}
	if !strings.HasPrefix(csvOut, "id,name,v,b\n1,Ann,1.5,0102\n") {
		t.Errorf("csv:\n%s", csvOut)
	}
	var doc []map[string]any
	if err := json.Unmarshal([]byte(export("json", false)), &doc); err != nil {
		t.Fatalf("json does not parse: %v", err)
	}
	if len(doc) != 3 || doc[2]["name"] != "o'brien" || doc[1]["v"] != nil {
		t.Errorf("json: %v", doc)
	}
	sqlOut := export("sql", false)
	if !strings.Contains(sqlOut, `INSERT INTO "query_result" ("id", "name", "v", "b") VALUES (3, 'o''brien', -2, X'');`) {
		t.Errorf("sql:\n%s", sqlOut)
	}
}

func TestExportTableWithFilters(t *testing.T) {
	rd := queryDB(t)
	var buf bytes.Buffer
	req := exportReq{Source: "table", Table: "t", Filters: []filter{{Col: "id", Op: "gt", Value: "1"}}, Sort: &sortSpec{Col: "id", Desc: true}, Format: "csv"}
	err := rd.guarded(context.Background(), func() error {
		rows, cols, table, err := openExport(context.Background(), rd, req)
		if err != nil {
			return err
		}
		defer rows.Close()
		return streamExport(&buf, rows, cols, req, table)
	})
	if err != nil || buf.String() != "id,name,v,b\n3,o'brien,-2,\n2,=1+1,,\n" {
		t.Errorf("table export: %v\n%s", err, buf.String())
	}
}

func TestNotesAndHistory(t *testing.T) {
	a := newTestApp(t)
	var it item
	a.json("owner", "POST", "/api/library/items", newItemReq{Name: "notes"}, &it)
	var m dbMeta
	a.json("owner", "POST", "/api/db/"+it.ID+"/saved", map[string]string{"name": "All", "sql": "SELECT 1"}, &m)
	if len(m.Saved) != 1 || m.Saved[0].Name != "All" {
		t.Fatalf("saved: %+v", m)
	}
	if w := a.do("owner", "POST", "/api/db/"+it.ID+"/saved", map[string]string{"name": " ", "sql": "x"}); w.Code != 400 {
		t.Errorf("empty name: %d", w.Code)
	}
	var res queryRes
	a.json("owner", "POST", "/api/db/"+it.ID+"/query", queryReq{SQL: "SELECT 2 AS two"}, &res)
	if w := a.do("owner", "POST", "/api/db/"+it.ID+"/query", queryReq{SQL: "DELETE FROM x"}); w.Code != 422 {
		t.Errorf("refused write: %d", w.Code)
	}
	a.json("owner", "GET", "/api/db/"+it.ID+"/meta", nil, &m)
	if len(m.History) != 2 || m.History[0].Error == "" || m.History[1].Rows != 1 {
		t.Fatalf("history: %+v", m.History)
	}
	if w := a.do("owner", "DELETE", "/api/db/"+it.ID+"/history", nil); w.Code != 204 {
		t.Fatalf("clear history: %d", w.Code)
	}
	a.json("owner", "GET", "/api/db/"+it.ID+"/meta", nil, &m)
	if len(m.History) != 0 || len(m.Saved) != 1 {
		t.Errorf("after clear: %+v", m)
	}
	if w := a.do("owner", "DELETE", "/api/db/"+it.ID+"/saved/"+m.Saved[0].ID, nil); w.Code != 204 {
		t.Fatalf("delete saved: %d", w.Code)
	}
	a.json("owner", "GET", "/api/db/"+it.ID+"/meta", nil, &m)
	if len(m.Saved) != 0 {
		t.Errorf("after delete: %+v", m)
	}
	// Notes are private to the person.
	if w := a.do("mallory", "GET", "/api/db/"+it.ID+"/meta", nil); w.Code != 404 {
		t.Errorf("another person read the notes: %d", w.Code)
	}
}

func TestCancelStopsARunningQuery(t *testing.T) {
	a := newTestApp(t)
	var it item
	a.json("owner", "POST", "/api/library/items", newItemReq{Name: "slow"}, &it)
	// Returns one row, then keeps working: only the interrupt can end it.
	slow := "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c) SELECT x FROM c WHERE x = 1 OR x < 0"
	done := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		done <- a.do("owner", "POST", "/api/db/"+it.ID+"/query", queryReq{SQL: slow, QueryID: "q1"})
	}()
	// The cancel may arrive before the query has registered itself, so keep
	// asking until the query answers.
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		select {
		case w := <-done:
			if w.Code != 422 || !strings.Contains(w.Body.String(), "Cancelled") {
				t.Fatalf("after cancel: %d %s", w.Code, w.Body.String())
			}
			return
		case <-time.After(100 * time.Millisecond):
			a.do("owner", "POST", "/api/db/"+it.ID+"/cancel", map[string]string{"queryId": "q1"})
		}
	}
	t.Fatal("the query was not cancelled")
}
