package commands

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"text/tabwriter"

	"github.com/marquekey/marquekey/apps/cli/internal/api"
	"github.com/marquekey/marquekey/apps/cli/internal/app"
	"github.com/marquekey/marquekey/apps/cli/internal/auth"
	"github.com/marquekey/marquekey/apps/cli/internal/contexts"
	"github.com/marquekey/marquekey/apps/cli/internal/output"

	"github.com/spf13/cobra"
)

const productPrefix = "prod_"

func All(a *app.App) []*cobra.Command {
	return []*cobra.Command{
		productsCommand(a), plansCommand(a), customersCommand(a), licensesCommand(a), activationsCommand(a),
		eventsCommand(a), logsCommand(a), doctorCommand(a), brandCommand(a),
	}
}

type session struct {
	app  *app.App
	conn *auth.Connection
	mode string
}

func open(ctx context.Context, a *app.App) (*session, error) {
	conn, _, err := contexts.Connect(ctx, a)
	if err != nil {
		return nil, err
	}
	return &session{app: a, conn: conn}, nil
}

func (s *session) call(ctx context.Context, method string, path string, query url.Values, body any) (any, error) {
	var result any
	err := s.conn.Call(ctx, api.Request{Method: method, Path: path, Query: query, Body: body}, &result)
	return result, err
}

func (s *session) object(ctx context.Context, method string, path string, query url.Values, body any) (map[string]any, error) {
	result, err := s.call(ctx, method, path, query, body)
	if err != nil {
		return nil, err
	}
	object, _ := result.(map[string]any)
	if object == nil {
		object = map[string]any{}
	}
	return object, nil
}

func (s *session) productContext() string {
	if s.app.Out.Context == nil {
		return ""
	}
	return s.app.Out.Context.Product
}

type paging struct {
	limit  int
	cursor string
	all    bool
}

func (p *paging) bind(cmd *cobra.Command) {
	cmd.Flags().IntVar(&p.limit, "limit", 0, "items per page")
	cmd.Flags().StringVar(&p.cursor, "cursor", "", "continue after the nextCursor of a previous page")
	cmd.Flags().BoolVar(&p.all, "all", false, "follow nextCursor and join every page")
}

func (p *paging) apply(query url.Values) {
	if p.limit > 0 {
		query.Set("limit", strconv.Itoa(p.limit))
	}
	if p.cursor != "" {
		query.Set("cursor", p.cursor)
	}
}

const maxPages = 1000

func (s *session) page(ctx context.Context, path string, query url.Values, p *paging) (map[string]any, error) {
	p.apply(query)
	first, err := s.object(ctx, http.MethodGet, path, query, nil)
	if err != nil || !p.all {
		return first, err
	}
	items, _ := first["data"].([]any)
	page := first
	for count := 1; count < maxPages; count++ {
		next, _ := page["nextCursor"].(string)
		if next == "" {
			break
		}
		query.Set("cursor", next)
		if page, err = s.object(ctx, http.MethodGet, path, query, nil); err != nil {
			return nil, err
		}
		more, _ := page["data"].([]any)
		items = append(items, more...)
	}
	return map[string]any{"data": items, "nextCursor": nil}, nil
}

func (s *session) productByRef(ctx context.Context, ref string) (map[string]any, error) {
	if ref == "" {
		return nil, (&output.Error{Code: "invalid_flag", Message: "this needs a product: pass --product <slug or id>"}).
			WithNext(output.Next{Command: s.app.Name + " products list", Reason: "see the products"})
	}
	product, found, err := s.conn.FindProduct(ctx, ref)
	if err != nil {
		return nil, err
	}
	if !found {
		return nil, &output.Error{Code: "invalid_flag", Message: "there is no product with the slug or id " + ref, Status: http.StatusNotFound}
	}
	return product, nil
}

func (s *session) productID(ctx context.Context, ref string) (string, error) {
	if strings.HasPrefix(ref, productPrefix) {
		return ref, nil
	}
	product, err := s.productByRef(ctx, ref)
	if err != nil {
		return "", err
	}
	id, _ := product["id"].(string)
	return id, nil
}

func (s *session) credential(ctx context.Context) (*auth.CurrentCredential, error) {
	credential := &auth.CurrentCredential{}
	if err := s.conn.JSON(ctx, http.MethodGet, "/v1/credentials/current", nil, credential); err != nil {
		return nil, err
	}
	return credential, nil
}

func (s *session) effectiveMode(ctx context.Context) (string, error) {
	if s.mode != "" {
		return s.mode, nil
	}
	mode, err := s.conn.Mode(ctx)
	if err != nil {
		return "", err
	}
	s.mode = mode
	return mode, nil
}

func (s *session) confirmWord(ctx context.Context) (string, error) {
	if ref := s.productContext(); ref != "" {
		if !strings.HasPrefix(ref, productPrefix) {
			return ref, nil
		}
		product, err := s.productByRef(ctx, ref)
		if err != nil {
			return "", err
		}
		if slug, _ := product["slug"].(string); slug != "" {
			return slug, nil
		}
	}
	credential, err := s.credential(ctx)
	if err != nil {
		return "", err
	}
	return credential.Vendor.Slug, nil
}

func (s *session) guard(ctx context.Context, yes bool, operationID string, action string) error {
	writesLive, err := api.WritesLive(operationID)
	if err != nil || yes {
		return err
	}
	return s.confirmLive(ctx, writesLive, action)
}

func (s *session) confirmLive(ctx context.Context, writesLive bool, action string) error {
	if !writesLive {
		mode, err := s.effectiveMode(ctx)
		if err != nil {
			return err
		}
		if mode != contexts.ModeLive {
			return nil
		}
	}
	word, err := s.confirmWord(ctx)
	if err != nil {
		return err
	}
	next := output.Next{Command: s.app.NextContext().Retry(append(append([]string{}, s.app.CommandPath...), "--yes")...), Reason: "confirm without asking"}
	answer, err := s.app.Ask(fmt.Sprintf("This changes live mode (%s). Type %s to continue:", action, word), next)
	if err != nil {
		return err
	}
	if answer != word {
		return output.Fail("canceled", "nothing was changed: %q is not %q", answer, word)
	}
	return nil
}

func ConfirmLiveWrite(ctx context.Context, a *app.App, conn *auth.Connection, action string, writesLive bool) error {
	return (&session{app: a, conn: conn}).confirmLive(ctx, writesLive, action)
}

func yesFlag(cmd *cobra.Command) *bool {
	yes := new(bool)
	cmd.Flags().BoolVar(yes, "yes", false, "do not ask for the product slug when writing to live mode")
	return yes
}

func cell(value any) string {
	switch typed := value.(type) {
	case nil:
		return "-"
	case string:
		if typed == "" {
			return "-"
		}
		return output.Printable(typed)
	case float64:
		return strconv.FormatFloat(typed, 'f', -1, 64)
	case bool:
		return strconv.FormatBool(typed)
	case []any:
		parts := make([]string, 0, len(typed))
		for _, item := range typed {
			parts = append(parts, cell(item))
		}
		if len(parts) == 0 {
			return "-"
		}
		return strings.Join(parts, ",")
	}
	encoded, _ := json.Marshal(value)
	return string(encoded)
}

func (s *session) table(result map[string]any, columns ...string) {
	if s.app.Out.JSON {
		return
	}
	items, _ := result["data"].([]any)
	if len(items) == 0 {
		s.app.Out.Notice("nothing found")
		return
	}
	writer := tabwriter.NewWriter(s.app.Stdout, 0, 4, 2, ' ', 0)
	fmt.Fprintln(writer, strings.ToUpper(strings.Join(columns, "\t")))
	for _, item := range items {
		row, _ := item.(map[string]any)
		cells := make([]string, 0, len(columns))
		for _, column := range columns {
			cells = append(cells, cell(row[column]))
		}
		fmt.Fprintln(writer, strings.Join(cells, "\t"))
	}
	_ = writer.Flush()
	if next, _ := result["nextCursor"].(string); next != "" {
		s.app.Out.Notice("more: pass --cursor %s or --all", next)
	}
}

func (s *session) fields(result map[string]any, names ...string) {
	if s.app.Out.JSON {
		return
	}
	writer := tabwriter.NewWriter(s.app.Stdout, 0, 4, 2, ' ', 0)
	for _, name := range names {
		if value, found := result[name]; found {
			fmt.Fprintf(writer, "%s:\t%s\n", name, cell(value))
		}
	}
	_ = writer.Flush()
}

func sub(result map[string]any, name string) map[string]any {
	object, _ := result[name].(map[string]any)
	if object == nil {
		return map[string]any{}
	}
	return object
}

func writeFile(path string, data []byte, mode os.FileMode) error {
	if err := os.WriteFile(path, data, mode); err != nil {
		return output.Fail("local_error", "cannot write %s: %v", path, err)
	}
	return nil
}

func readFile(flag string, path string) ([]byte, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, &output.Error{Code: "invalid_flag", Message: "cannot read " + flag + " " + path + ": " + err.Error(), Path: flag}
	}
	return data, nil
}

func operationName(resource string, command string) string {
	words := strings.Split(command, "-")
	for index := 1; index < len(words); index++ {
		if words[index] != "" {
			words[index] = strings.ToUpper(words[index][:1]) + words[index][1:]
		}
	}
	return resource + "." + strings.Join(words, "")
}
