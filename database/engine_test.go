package main

import (
	"strings"
	"testing"
)

// The MySQL SQL is checked without a server: quoting, placeholders, the
// filters and the cell expressions.
func TestMySQLDialect(t *testing.T) {
	d := dialect{engine: "mysql"}
	if got := d.quote("a`b"); got != "`a``b`" {
		t.Errorf("quote: %s", got)
	}
	if d.ph(3) != "?" {
		t.Error("MySQL placeholders are ?")
	}
	tbl := &tableInfo{Name: "t", Columns: []column{{Name: "id", Type: "int"}, {Name: "body", Type: "text"}, {Name: "data", Type: "blob"}}}
	wh, args, err := d.filterSQL(tbl, []filter{{Col: "id", Op: "eq", Value: "5"}, {Col: "body", Op: "contains", Value: "50%"}})
	if err != nil || wh != " WHERE `id` = ? AND CAST(`body` AS CHAR) LIKE ? ESCAPE '\\'" || len(args) != 2 || args[1] != "%50\\%%" {
		t.Errorf("filters: %q %v %v", wh, args, err)
	}
	if _, _, err := d.filterSQL(tbl, []filter{{Col: "nope", Op: "eq", Value: "1"}}); err == nil {
		t.Error("an unknown column is refused")
	}
	v, s := d.valueExpr(column{Name: "data", Type: "blob"})
	if !strings.Contains(v, "HEX(SUBSTRING(`data`, 1, 16))") || s != "LENGTH(`data`)" {
		t.Errorf("blob expression: %s / %s", v, s)
	}
	v, _ = d.valueExpr(column{Name: "body", Type: "text"})
	if !strings.Contains(v, "CASE WHEN LENGTH(CAST(`body` AS CHAR)) >") {
		t.Errorf("text expression does not cut: %s", v)
	}
	if kindOf("mysql", "bigint unsigned") != "integer" || kindOf("mysql", "decimal(10,2)") != "real" || kindOf("mysql", "varbinary(16)") != "blob" || kindOf("mysql", "varchar(20)") != "text" {
		t.Error("MySQL column kinds")
	}
}

// The PostgreSQL side of the same checks, without a server.
func TestPostgresDialectAndKinds(t *testing.T) {
	d := dialect{engine: "postgres"}
	if got := d.quote(`a"b`); got != `"a""b"` {
		t.Errorf("quote: %s", got)
	}
	if d.ph(2) != "$2" {
		t.Error("PostgreSQL placeholders are $n")
	}
	tbl := &tableInfo{Name: "t", Columns: []column{{Name: "id", Type: "integer"}, {Name: "b", Type: "bytea"}}}
	_, args, _ := d.filterSQL(tbl, []filter{{Col: "id", Op: "gt", Value: "3"}, {Col: "id", Op: "lt", Value: "9"}})
	if len(args) != 2 {
		t.Errorf("args: %v", args)
	}
	if kindOf("postgres", "bigint") != "integer" || kindOf("postgres", "numeric(12,2)") != "real" || kindOf("postgres", "bytea") != "blob" || kindOf("postgres", "date") != "text" {
		t.Error("PostgreSQL column kinds")
	}
	// A value over the cell limit is a size with no text: the page shows it as too large.
	size := int64(cellLimit + 1)
	if got := serverCell("text", &size, nil); got[0] != "t" || got[3] != 1 {
		t.Errorf("too large: %v", got)
	}
	if got := serverCell("integer", nil, nil); got[0] != "n" {
		t.Errorf("NULL: %v", got)
	}
}

// Changed and unchanged settings give different signatures, so an edit closes
// the open connection.
func TestSignatureChangesWithSettings(t *testing.T) {
	c := connection{Engine: "postgres", Host: "db.example.net", Port: 5432, Database: "shop", User: "app", Password: "a"}
	before := signature(c)
	c.Password = "b"
	if signature(c) == before {
		t.Error("a new password must count as a change")
	}
}
