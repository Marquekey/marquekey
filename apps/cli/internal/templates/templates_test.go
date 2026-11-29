package templates

import (
	"strings"
	"testing"
)

func TestRenderAndLookup(t *testing.T) {
	text, err := Snippet("go", "server")
	if err != nil {
		t.Fatal(err)
	}
	out := Render(text, map[string]string{"product": `"prod_x"`, "publicKey": `[]string{"mk_pub_test_x"}`, "server": `"https://example.com"`})
	if strings.Contains(out, "{{product}}") || !strings.Contains(out, "{{licenseKey}}") {
		t.Fatalf("unexpected render: %s", out)
	}
}
