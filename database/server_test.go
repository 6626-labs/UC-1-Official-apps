package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"math/rand"
	"net"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
)

// The server tests need a PostgreSQL on this computer. DATABASE_TEST_PG_PORT
// and DATABASE_TEST_PG_PASSWORD point at it (default: 55433, user uc1test);
// without one the tests are skipped. Each test makes its own database and
// drops it afterwards.

// loopbackPolicy lets the tests reach the PostgreSQL on this computer. The
// production policy (deviceAddressPolicy) is tested separately.
func loopbackPolicy(net.IP) error { return nil }

func testPGConfig() (host string, port int, user, pass string) {
	port, _ = strconv.Atoi(envOr("DATABASE_TEST_PG_PORT", "55433"))
	return "127.0.0.1", port, envOr("DATABASE_TEST_PG_USER", "uc1test"), envOr("DATABASE_TEST_PG_PASSWORD", "test-secret-1")
}

func envOr(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}

func pgConnect(t *testing.T, db string) *pgx.Conn {
	t.Helper()
	host, port, user, pass := testPGConfig()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	conn, err := pgx.Connect(ctx, fmt.Sprintf("host=%s port=%d dbname=%s user=%s password=%s sslmode=disable", host, port, db, user, pass))
	if err != nil {
		t.Skipf("no PostgreSQL for the server tests: %v", err)
	}
	return conn
}

// pgFixture makes a database with the cases the page must show correctly and
// returns the connection settings the app uses for it.
func pgFixture(t *testing.T) connection {
	t.Helper()
	admin := pgConnect(t, "postgres")
	defer admin.Close(context.Background())
	name := fmt.Sprintf("uc1_test_%d", rand.Int63())
	if _, err := admin.Exec(context.Background(), "CREATE DATABASE "+name); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		a := pgConnect(t, "postgres")
		defer a.Close(context.Background())
		_, _ = a.Exec(context.Background(), "DROP DATABASE IF EXISTS "+name+" WITH (FORCE)")
	})
	db := pgConnect(t, name)
	defer db.Close(context.Background())
	ctx := context.Background()
	stmts := []string{
		`CREATE TABLE customers(id integer PRIMARY KEY, name text NOT NULL, email text, total numeric(12,2), born date, active boolean, note text)`,
		`INSERT INTO customers SELECT i, 'Name ' || i, 'n' || i || '@example.com', i * 1.25, DATE '2000-01-01' + i, i % 2 = 0, CASE WHEN i % 3 = 0 THEN NULL ELSE 'note ' || i END FROM generate_series(1, 250) i`,
		`UPDATE customers SET name = '<img src=x onerror=alert(1)>' WHERE id = 1`,
		`CREATE TABLE orders(id bigint PRIMARY KEY, customer_id integer REFERENCES customers(id), amount bigint, payload bytea)`,
		`INSERT INTO orders VALUES (9007199254740993, 1, 9007199254740993, '\x89504e470d0a1a0a0000'), (2, 2, 5, NULL)`,
		`CREATE TABLE nokey(a text, b integer)`,
		`INSERT INTO nokey VALUES ('x', 1), ('y', 2), ('z', 3)`,
		`CREATE TABLE "t""x"("c""1" text PRIMARY KEY, v text)`,
		`INSERT INTO "t""x" VALUES ('<b onmouseover=alert(2)>', '"; DROP TABLE customers; --')`,
		`CREATE VIEW v_customers AS SELECT id, name FROM customers`,
	}
	for _, s := range stmts {
		if _, err := db.Exec(ctx, s); err != nil {
			t.Fatalf("%s: %v", s, err)
		}
	}
	host, port, user, pass := testPGConfig()
	return connection{Name: "fixture", Engine: "postgres", Host: host, Port: port, Database: name, User: user, Password: pass, TLS: "off"}
}

// createServer adds the connection through the API and returns its item id.
func createServer(t *testing.T, a *testApp, cookie string, c connection) string {
	t.Helper()
	req := map[string]any{"name": c.Name, "engine": c.Engine, "host": c.Host, "port": c.Port, "database": c.Database, "user": c.User, "password": c.Password, "tls": c.TLS}
	var v connView
	withCookie(t, a, cookie, "owner", "POST", "/api/connections", req, &v)
	return v.ID
}

// sget is a call to a server item with the vault cookie.
func sget(t *testing.T, a *testApp, cookie, method, path string, body any, into any) int {
	t.Helper()
	w := a.do("owner", method, path, body, "Cookie", cookie)
	if w.Code == 200 && into != nil {
		if err := json.Unmarshal(w.Body.Bytes(), into); err != nil {
			t.Fatalf("%s %s: %v\n%s", method, path, err, w.Body.String())
		}
	}
	return w.Code
}

func serverApp(t *testing.T) (*testApp, string) {
	t.Helper()
	a := newTestAppWith(t, loopbackPolicy)
	return a, unlockAs(t, a, "owner", "long enough pass")
}

func TestServerBrowseAndTypes(t *testing.T) {
	fx := pgFixture(t)
	a, cookie := serverApp(t)
	id := createServer(t, a, cookie, fx)
	base := "/api/db/" + id + "/"

	var schema schemaRes
	if code := sget(t, a, cookie, "GET", base+"schema", nil, &schema); code != 200 {
		t.Fatalf("schema: %d", code)
	}
	names := map[string]bool{}
	for _, o := range schema.Tables {
		names[o.Name] = true
	}
	for _, want := range []string{"customers", "orders", "nokey", `t"x`} {
		if !names[want] {
			t.Errorf("table %q not listed: %+v", want, schema.Tables)
		}
	}
	if len(schema.Views) != 1 || schema.Views[0].Name != "v_customers" {
		t.Errorf("views: %+v", schema.Views)
	}

	var info tableInfo
	sget(t, a, cookie, "GET", base+"table?name=customers", nil, &info)
	if len(info.Columns) != 7 || info.Columns[0].PK != 1 || info.Columns[1].NotNull != true {
		t.Errorf("customers structure: %+v", info.Columns)
	}
	if info.Columns[3].Type != "numeric(12,2)" {
		t.Errorf("type of total: %q", info.Columns[3].Type)
	}
	var ord tableInfo
	sget(t, a, cookie, "GET", base+"table?name=orders", nil, &ord)
	if len(ord.Keys) != 1 || ord.Keys[0].From != "customer_id" || ord.Keys[0].Table != "customers" || ord.Keys[0].To != "id" {
		t.Errorf("foreign keys: %+v", ord.Keys)
	}
	var keyless tableInfo
	sget(t, a, cookie, "GET", base+"table?name=nokey", nil, &keyless)
	for _, c := range keyless.Columns {
		if c.PK != 0 {
			t.Errorf("a keyless table has a key: %+v", keyless.Columns)
		}
	}

	var page rowsRes
	if code := sget(t, a, cookie, "POST", base+"rows", rowsReq{Table: "customers"}, &page); code != 200 {
		t.Fatalf("rows: %d", code)
	}
	if len(page.Rows) != 200 || !page.More {
		t.Fatalf("page: %d rows, more=%v", len(page.Rows), page.More)
	}
	raw, _ := json.Marshal(page.Rows[0])
	// The payload is data: a text cell with the characters exactly as stored.
	if name := page.Rows[0][1].([]any); name[0] != "t" || name[1] != "<img src=x onerror=alert(1)>" {
		t.Errorf("the script payload is not plain text: %s", raw)
	}
	if !strings.Contains(string(raw), `["i","1"]`) || !strings.Contains(string(raw), `["r","1.25"]`) {
		t.Errorf("row 1: %s", raw)
	}
	// 64-bit integers and bytea.
	var orders rowsRes
	sget(t, a, cookie, "POST", base+"rows", rowsReq{Table: "orders", Sort: &sortSpec{Col: "id", Desc: true}}, &orders)
	first, _ := json.Marshal(orders.Rows[0])
	if !strings.Contains(string(first), `["i","9007199254740993"]`) {
		t.Errorf("64-bit integer rounded: %s", first)
	}
	if !strings.Contains(string(first), `["b","89504e470d0a1a0a0000",10,"image/png"]`) {
		t.Errorf("bytea cell: %s", first)
	}
	// Hostile table name and value.
	var hostile rowsRes
	sget(t, a, cookie, "POST", base+"rows", rowsReq{Table: `t"x`}, &hostile)
	if len(hostile.Rows) != 1 || !strings.Contains(fmt.Sprint(hostile.Rows[0][1]), "DROP TABLE") {
		t.Errorf("hostile names: %+v", hostile.Rows)
	}
	// Booleans come back as text.
	var booleans rowsRes
	sget(t, a, cookie, "POST", base+"rows", rowsReq{Table: "customers", Cols: []string{"id", "active"}, Filters: []filter{{Col: "id", Op: "eq", Value: "2"}}}, &booleans)
	if len(booleans.Rows) != 1 || fmt.Sprint(booleans.Rows[0][1]) != "[t true]" {
		t.Errorf("boolean: %v", booleans.Rows)
	}
}

func TestServerFiltersSortAndPages(t *testing.T) {
	fx := pgFixture(t)
	a, cookie := serverApp(t)
	id := createServer(t, a, cookie, fx)
	base := "/api/db/" + id + "/"
	count := func(f []filter) string {
		var out map[string]string
		sget(t, a, cookie, "POST", base+"count", rowsReq{Table: "customers", Filters: f}, &out)
		return out["count"]
	}
	if n := count([]filter{{Col: "id", Op: "eq", Value: "5"}}); n != "1" {
		t.Errorf("equals: %s", n)
	}
	if n := count([]filter{{Col: "id", Op: "gt", Value: "240"}}); n != "10" {
		t.Errorf("greater: %s", n)
	}
	if n := count([]filter{{Col: "name", Op: "contains", Value: "%"}}); n != "0" {
		t.Errorf("the wildcard in a filter must be literal: %s", n)
	}
	if n := count([]filter{{Col: "note", Op: "null"}}); n == "0" {
		t.Errorf("is NULL found nothing")
	}
	if n := count([]filter{{Col: "id", Op: "eq", Value: "x; DROP TABLE customers"}}); n != "0" && n != "" {
		t.Errorf("hostile filter value: %s", n)
	}
	var desc rowsRes
	sget(t, a, cookie, "POST", base+"rows", rowsReq{Table: "customers", Sort: &sortSpec{Col: "id", Desc: true}, Offset: 200}, &desc)
	if len(desc.Rows) != 50 || desc.More {
		t.Fatalf("second page: %d rows more=%v", len(desc.Rows), desc.More)
	}
	if fmt.Sprint(desc.Rows[0][0]) != "[i 50]" {
		t.Errorf("sorted page starts at %v", desc.Rows[0][0])
	}
	// A bad sort column is refused, not put in SQL.
	if code := sget(t, a, cookie, "POST", base+"rows", rowsReq{Table: "customers", Sort: &sortSpec{Col: "id; DROP"}}, nil); code != 400 {
		t.Errorf("bad sort column: %d", code)
	}
}

func TestServerQueries(t *testing.T) {
	fx := pgFixture(t)
	a, cookie := serverApp(t)
	id := createServer(t, a, cookie, fx)
	base := "/api/db/" + id + "/"
	run := func(sql string) (*queryRes, int, string) {
		var res queryRes
		w := a.do("owner", "POST", base+"query", queryReq{SQL: sql}, "Cookie", cookie)
		if w.Code == 200 {
			_ = json.Unmarshal(w.Body.Bytes(), &res)
		}
		return &res, w.Code, w.Body.String()
	}
	res, code, body := run("SELECT id, name FROM customers WHERE id <= 3 ORDER BY id")
	if code != 200 || len(res.Rows) != 3 {
		t.Fatalf("select: %d %s", code, body)
	}
	if _, code, body := run("UPDATE customers SET name = 'x' WHERE id = 2"); code != 422 || !strings.Contains(body, "only reads") {
		t.Errorf("write in read only: %d %s", code, body)
	}
	if _, code, _ := run("DELETE FROM customers"); code != 422 {
		t.Errorf("delete in read only: %d", code)
	}
	if _, code, body := run("SELECT 1; SELECT 2"); code != 422 || !strings.Contains(body, "one statement") {
		t.Errorf("two statements: %d %s", code, body)
	}
	if _, code, body := run("SELECT id,\n  nmae\nFROM customers"); code != 422 || !strings.Contains(body, `"line":2`) || !strings.Contains(body, `"column":3`) {
		t.Errorf("error position: %d %s", code, body)
	}
	if _, code, _ := run("SELECT pg_sleep(0)"); code != 200 {
		t.Errorf("pg_sleep: %d", code)
	}
	// The data is unchanged after the refused writes.
	var out map[string]string
	sget(t, a, cookie, "POST", base+"count", rowsReq{Table: "customers"}, &out)
	if out["count"] != "250" {
		t.Errorf("rows after refusals: %s", out["count"])
	}
}

func TestServerCancelStopsTheServer(t *testing.T) {
	fx := pgFixture(t)
	a, cookie := serverApp(t)
	id := createServer(t, a, cookie, fx)
	base := "/api/db/" + id + "/"
	done := make(chan int, 1)
	started := time.Now()
	go func() {
		w := a.do("owner", "POST", base+"query", queryReq{SQL: "SELECT pg_sleep(30)", QueryID: "slow"}, "Cookie", cookie)
		done <- w.Code
	}()
	deadline := time.Now().Add(20 * time.Second)
	for time.Now().Before(deadline) {
		select {
		case code := <-done:
			if code != 422 {
				t.Fatalf("cancelled query answered %d", code)
			}
			if time.Since(started) > 15*time.Second {
				t.Fatalf("the cancel took %s", time.Since(started))
			}
			return
		case <-time.After(300 * time.Millisecond):
			a.do("owner", "POST", base+"cancel", map[string]string{"queryId": "slow"}, "Cookie", cookie)
		}
	}
	t.Fatal("the query was not cancelled")
}

func TestServerExports(t *testing.T) {
	fx := pgFixture(t)
	a, cookie := serverApp(t)
	id := createServer(t, a, cookie, fx)
	base := "/api/db/" + id + "/"
	csvOut := a.do("owner", "POST", base+"export", exportReq{Source: "table", Table: "customers", Format: "csv", Filters: []filter{{Col: "id", Op: "gt", Value: "245"}}, Sort: &sortSpec{Col: "id"}, FormulaSafe: true}, "Cookie", cookie)
	if csvOut.Code != 200 {
		t.Fatalf("csv: %d %s", csvOut.Code, csvOut.Body.String())
	}
	lines := strings.Split(strings.TrimSpace(csvOut.Body.String()), "\n")
	if len(lines) != 6 || !strings.HasPrefix(lines[0], "id,name,email,total") {
		t.Errorf("csv:\n%s", csvOut.Body.String())
	}
	if !strings.Contains(csvOut.Header().Get("Content-Disposition"), "customers.csv") {
		t.Errorf("file name: %s", csvOut.Header().Get("Content-Disposition"))
	}
	js := a.do("owner", "POST", base+"export", exportReq{Source: "query", SQL: "SELECT id, total, active, born FROM customers WHERE id <= 2 ORDER BY id", Format: "json"}, "Cookie", cookie)
	var doc []map[string]any
	if err := json.Unmarshal(js.Body.Bytes(), &doc); err != nil || len(doc) != 2 {
		t.Fatalf("json: %v %s", err, js.Body.String())
	}
	sqlOut := a.do("owner", "POST", base+"export", exportReq{Source: "table", Table: "customers", Format: "sql", Filters: []filter{{Col: "id", Op: "eq", Value: "2"}}}, "Cookie", cookie)
	if !strings.Contains(sqlOut.Body.String(), `INSERT INTO "customers" ("id", "name"`) {
		t.Errorf("sql inserts:\n%s", sqlOut.Body.String())
	}
	_ = bytes.MinRead
}

// TestServerErrorsNameTheStep checks that a failed connection says which step
// failed, and that the message names no password or user name.
func TestServerErrorsNameTheStep(t *testing.T) {
	fx := pgFixture(t)
	a, cookie := serverApp(t)
	cases := []struct {
		name string
		mut  func(c *connection)
		step string
	}{
		{"wrong password", func(c *connection) { c.Password = "not-the-password" }, "login"},
		{"no such database", func(c *connection) { c.Database = "uc1_missing_db" }, "database"},
		{"encryption not offered", func(c *connection) { c.TLS = "verify-full" }, "tls"},
		{"nothing listens", func(c *connection) { c.Port = 1 }, "tcp"},
	}
	for _, tc := range cases {
		c := fx
		tc.mut(&c)
		id := createServer(t, a, cookie, c)
		w := a.do("owner", "GET", "/api/db/"+id+"/schema", nil, "Cookie", cookie)
		if w.Code != 502 || !strings.Contains(w.Body.String(), "("+tc.step+")") {
			t.Errorf("%s: %d %s, want step %s", tc.name, w.Code, w.Body.String(), tc.step)
		}
		if strings.Contains(w.Body.String(), "not-the-password") || strings.Contains(w.Body.String(), fx.Password) {
			t.Errorf("%s: the message names a password: %s", tc.name, w.Body.String())
		}
	}
}

// TestServerAddressPolicy is the production policy: this computer and the
// special addresses are refused, a LAN address is allowed.
func TestServerAddressPolicy(t *testing.T) {
	for _, s := range []string{"127.0.0.1", "::1", "0.0.0.0", "169.254.10.1", "fe80::1"} {
		if deviceAddressPolicy(net.ParseIP(s)) == nil {
			t.Errorf("%s should be refused", s)
		}
	}
	for _, s := range []string{"192.168.1.20", "10.0.0.5", "203.0.113.7"} {
		if deviceAddressPolicy(net.ParseIP(s)) != nil {
			t.Errorf("%s should be allowed", s)
		}
	}
	// Through the API, with the production policy, a loopback server is refused.
	a := newTestApp(t)
	cookie := unlockAs(t, a, "owner", "long enough pass")
	id := createServer(t, a, cookie, connection{Name: "local", Engine: "postgres", Host: "127.0.0.1", Port: 55433, Database: "postgres", User: "u", Password: "p", TLS: "off"})
	w := a.do("owner", "GET", "/api/db/"+id+"/schema", nil, "Cookie", cookie)
	if w.Code != 502 || !strings.Contains(w.Body.String(), "(address)") {
		t.Errorf("loopback through the device policy: %d %s", w.Code, w.Body.String())
	}
}

// TestServerWrites: staged changes reach the server by primary key, each one
// touches one row, and write mode is needed (and for production, the name).
func TestServerWrites(t *testing.T) {
	fx := pgFixture(t)
	a, cookie := serverApp(t)
	id := createServer(t, a, cookie, fx)
	base := "/api/db/" + id + "/"
	if code := sget(t, a, cookie, "POST", base+"changes", changesReq{Changes: []change{{Op: "delete", Table: "nokey", Key: map[string]*cellIn{}}}}, nil); code != 403 {
		t.Fatalf("changes without write mode: %d", code)
	}
	var mode map[string]any
	if code := sget(t, a, cookie, "POST", base+"mode", map[string]any{"write": true}, &mode); code != 200 {
		t.Fatalf("write mode: %d", code)
	}
	upd := change{Op: "update", Table: "customers", Key: map[string]*cellIn{"id": {K: "i", V: "5"}}, Values: map[string]*cellIn{"name": {K: "t", V: "O'Brien; DROP"}, "total": {K: "r", V: "9.5"}, "note": nil}}
	var pv changesRes
	sget(t, a, cookie, "POST", base+"changes", changesReq{Changes: []change{upd}, Preview: true}, &pv)
	want := `UPDATE "public"."customers" SET "name" = 'O''Brien; DROP', "note" = NULL, "total" = 9.5 WHERE "id" = 5`
	if len(pv.Statements) != 1 || pv.Statements[0] != want {
		t.Fatalf("preview: %v want %s", pv.Statements, want)
	}
	var res changesRes
	if code := sget(t, a, cookie, "POST", base+"changes", changesReq{Changes: []change{upd}}, &res); code != 200 || res.Applied != 1 {
		t.Fatalf("apply: %d %+v", code, res)
	}
	var out map[string]string
	sget(t, a, cookie, "POST", base+"query", queryReq{SQL: "SELECT name FROM customers WHERE id = 5"}, nil)
	var q queryRes
	sget(t, a, cookie, "POST", base+"query", queryReq{SQL: "SELECT name FROM customers WHERE id = 5"}, &q)
	if fmt.Sprint(q.Rows[0][0]) != "[t O'Brien; DROP]" {
		t.Fatalf("the change did not reach the server: %v", q.Rows)
	}
	_ = out
	// A batch with a change that matches no row is rolled back as a whole.
	bad := []change{
		{Op: "insert", Table: "customers", Values: map[string]*cellIn{"id": {K: "i", V: "900"}, "name": {K: "t", V: "New"}}},
		{Op: "update", Table: "customers", Key: map[string]*cellIn{"id": {K: "i", V: "99999"}}, Values: map[string]*cellIn{"name": {K: "t", V: "x"}}},
	}
	if code := sget(t, a, cookie, "POST", base+"changes", changesReq{Changes: bad}, nil); code != 400 {
		t.Fatalf("a batch with a missing row: %d", code)
	}
	var count map[string]string
	sget(t, a, cookie, "POST", base+"count", rowsReq{Table: "customers"}, &count)
	if count["count"] != "250" {
		t.Errorf("the insert of a failed batch was kept: %s", count["count"])
	}
	// The keyless table cannot be changed.
	if code := sget(t, a, cookie, "POST", base+"changes", changesReq{Changes: []change{{Op: "delete", Table: "nokey", Key: map[string]*cellIn{"a": {K: "t", V: "x"}}}}}, nil); code != 400 {
		t.Errorf("keyless table: %d", code)
	}
	// Insert and delete by key.
	sget(t, a, cookie, "POST", base+"changes", changesReq{Changes: []change{
		{Op: "insert", Table: "customers", Values: map[string]*cellIn{"id": {K: "i", V: "900"}, "name": {K: "t", V: "New"}}},
	}}, nil)
	sget(t, a, cookie, "POST", base+"changes", changesReq{Changes: []change{
		{Op: "delete", Table: "customers", Key: map[string]*cellIn{"id": {K: "i", V: "900"}}},
	}}, nil)
	sget(t, a, cookie, "POST", base+"count", rowsReq{Table: "customers"}, &count)
	if count["count"] != "250" {
		t.Errorf("after insert and delete: %s", count["count"])
	}
}

// TestServerProductionNeedsItsName: write mode on a production connection
// asks for the name, and the server checks it.
func TestServerProductionNeedsItsName(t *testing.T) {
	fx := pgFixture(t)
	a, cookie := serverApp(t)
	var v connView
	withCookie(t, a, cookie, "owner", "POST", "/api/connections", map[string]any{"name": "live shop", "engine": "postgres", "host": fx.Host, "port": fx.Port, "database": fx.Database, "user": fx.User, "password": fx.Password, "tls": "off", "production": true}, &v)
	base := "/api/db/" + v.ID + "/"
	if code := sget(t, a, cookie, "POST", base+"mode", map[string]any{"write": true}, nil); code != 400 {
		t.Fatalf("production without the name: %d", code)
	}
	if code := sget(t, a, cookie, "POST", base+"mode", map[string]any{"write": true, "confirm": "live sho"}, nil); code != 400 {
		t.Fatalf("a wrong name: %d", code)
	}
	if code := sget(t, a, cookie, "POST", base+"mode", map[string]any{"write": true, "confirm": "live shop"}, nil); code != 200 {
		t.Fatalf("the right name: %d", code)
	}
}
