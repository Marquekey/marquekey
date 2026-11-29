package mcp

import (
	"context"
	"net/http"
	"slices"
	"strconv"

	"github.com/marquekey/marquekey/apps/cli/internal/api"
	"github.com/marquekey/marquekey/apps/cli/internal/auth"
)

const confirmationArg = "The confirmationId of the preview, after the user approved it."

type write struct {
	tool         string
	operationID  string
	method       string
	path         string
	body         map[string]any
	resource     string
	summary      string
	effects      []string
	next         func(response map[string]any) []Next
	irreversible bool
}

func withoutSecrets(value any, names []string) any {
	switch typed := value.(type) {
	case map[string]any:
		for key, item := range typed {
			if slices.Contains(names, key) {
				delete(typed, key)
				continue
			}
			typed[key] = withoutSecrets(item, names)
		}
	case []any:
		for index, item := range typed {
			typed[index] = withoutSecrets(item, names)
		}
	}
	return value
}

func (c *Call) propose(ctx context.Context, conn *auth.Connection, w write) (any, error) {
	mode, err := c.Mode(ctx, conn)
	if err != nil {
		return nil, err
	}
	index, err := c.Server.index()
	if err != nil {
		return nil, err
	}
	operation := index.byID[w.operationID].operation
	command, invalid := c.CLICommand(operation, map[string]any{"id": w.resource}, w.body, mode)
	if invalid != nil {
		return nil, invalid
	}
	return c.Propose(ctx, conn, &Action{
		Tool:          w.tool,
		Target:        c.target(conn, mode, w.resource),
		Summary:       w.summary + " in " + TargetMode(mode, WritesLive(operation)) + " mode on " + instanceHost(conn),
		Effects:       w.effects,
		Request:       RequestView{OperationID: w.operationID, Method: w.method, Path: w.path, Body: w.body},
		WritesLive:    WritesLive(operation),
		Irreversible:  w.irreversible,
		TypeToConfirm: typedFor(w),
		UserCommands:  []Next{{Command: command, For: ForUser, Reason: "run it yourself"}},
		Execute: func(ctx context.Context, conn *auth.Connection, confirmationID string) (any, error) {
			request := api.Request{Method: w.method, Path: w.path}
			if w.body != nil {
				request.Body = w.body
			}
			if operation.Has("header", idempotencyKey) {
				request.Headers = http.Header{"Idempotency-Key": {confirmationID}}
			}
			var response map[string]any
			if err := conn.Call(ctx, request, &response); err != nil {
				return nil, err
			}
			withoutSecrets(response, operation.Secrets)
			result := map[string]any{"status": "done", "response": clipStrings(response)}
			if w.next != nil {
				result["next"] = w.next(response)
			}
			return result, nil
		},
	})
}

func sendKeyNext(licenseID string) []Next {
	if licenseID == "" {
		return []Next{}
	}
	return []Next{{Tool: "call_operation", Arguments: map[string]any{"operationId": "licenses.sendKey", "params": map[string]any{"id": licenseID}}, Reason: "the key never passes through the MCP; email it to the contacts of the customer"}}
}

func licenseOf(response map[string]any) string {
	license, _ := response["license"].(map[string]any)
	id, _ := license["id"].(string)
	if id == "" {
		id, _ = response["id"].(string)
	}
	return id
}

var createLicenseSpec = Spec{
	Name:        "create_license",
	Title:       "Create license",
	Description: "Creates a license of a plan for a customer, or a trial of a product with term trial, after the user confirms; the key is never returned." + writeSentence,
	Input: map[string]any{
		"customer":       StringArg("Required. Customer id."),
		"plan":           StringArg("Plan id. Required unless term is trial."),
		"product":        StringArg("Product slug or id, for a trial. Default: the product of the CLI context."),
		"term":           EnumArg("Default: the term of the plan.", "fixed", "perpetual", "trial"),
		"contractEndsAt": StringArg("End of a fixed term, RFC 3339."),
		"maxActivations": IntegerArg("Override of the activations of the plan."),
		"sendKey":        BooleanArg("Email the key to the contacts of the customer. Default false."),
		"confirmationId": StringArg(confirmationArg),
	},
	Required: []string{"customer"},
	Result:   []string{"status", "confirmationId", "target", "summary", "response", "next"},
}

func createLicense(ctx context.Context, c *Call) (any, error) {
	if result, handled, err := c.Resume(ctx, "create_license"); handled {
		return result, err
	}
	customer, plan := c.Args.ID("customer"), c.Args.ID("plan")
	term := c.Args.Enum("term", "", "fixed", "perpetual", "trial")
	endsAt, maxActivations, sendKey := c.Args.String("contractEndsAt"), c.Args.Int("maxActivations", 0), c.Args.Bool("sendKey")
	if term != "trial" {
		c.Args.Require("plan")
	}
	conn, err := c.open(ctx, "customer")
	if err != nil {
		return nil, err
	}
	if term == "trial" {
		productID, err := c.productID(ctx, conn, true)
		if err != nil {
			return nil, err
		}
		return c.propose(ctx, conn, write{
			tool: "create_license", operationID: "trials.create", method: http.MethodPost, path: "/v1/trials",
			body:     map[string]any{"productId": productID, "customerId": customer},
			resource: productID,
			summary:  "Start a trial of " + productID + " for customer " + customer,
			effects:  []string{"creates a trial license with the trial terms of the product; the key is not shown here"},
			next:     func(response map[string]any) []Next { return sendKeyNext(licenseOf(response)) },
		})
	}
	body := map[string]any{"customerId": customer, "planId": plan}
	effects := []string{"creates an active license; the key is not shown here"}
	if term != "" {
		body["term"] = term
	}
	if endsAt != "" {
		body["contractEndsAt"] = endsAt
	}
	if maxActivations > 0 {
		body["overrides"] = map[string]any{"maxActivations": maxActivations}
		effects = append(effects, "allows "+strconv.Itoa(maxActivations)+" activations instead of those of the plan")
	}
	if sendKey {
		body["sendKey"] = true
		effects = append(effects, "emails the key to the contacts of the customer")
	}
	return c.propose(ctx, conn, write{
		tool: "create_license", operationID: "licenses.create", method: http.MethodPost, path: "/v1/licenses", body: body,
		resource: customer,
		summary:  "Create a license of plan " + plan + " for customer " + customer,
		effects:  effects,
		next: func(response map[string]any) []Next {
			if sendKey {
				return []Next{}
			}
			return sendKeyNext(licenseOf(response))
		},
	})
}

func (c *Call) licenseWrite(ctx context.Context, tool string, operationID string, path string, verb string, effects []string, next func(map[string]any) []Next) (any, error) {
	if result, handled, err := c.Resume(ctx, tool); handled {
		return result, err
	}
	id := c.Args.ID("license")
	conn, err := c.open(ctx, "license")
	if err != nil {
		return nil, err
	}
	var license licenseDetail
	if err := get(ctx, conn, escaped("/v1/licenses/%s", id), nil, &license); err != nil {
		return nil, err
	}
	return c.propose(ctx, conn, write{
		tool: tool, operationID: operationID, method: http.MethodPost, path: escaped(path, id), resource: id,
		summary: verb + " license " + id + " (customer " + license.CustomerID + ", plan " + license.PlanID + ", now " + license.Status + ")",
		effects: effects, next: next,
	})
}

var licenseWriteInput = map[string]any{
	"license":        StringArg("Required. License id."),
	"confirmationId": StringArg(confirmationArg),
}

var suspendLicenseSpec = Spec{
	Name:        "suspend_license",
	Title:       "Suspend license",
	Description: "Suspends a license after the user confirms; its instances get serverStatus suspended on the next refresh." + writeSentence,
	Input:       licenseWriteInput,
	Required:    []string{"license"},
	Result:      []string{"status", "confirmationId", "target", "summary", "response"},
}

func suspendLicense(ctx context.Context, c *Call) (any, error) {
	return c.licenseWrite(ctx, "suspend_license", "licenses.suspend", "/v1/licenses/%s/suspend", "Suspend",
		[]string{"its instances stop working on their next refresh; resume_license undoes it"}, nil)
}

var resumeLicenseSpec = Spec{
	Name:        "resume_license",
	Title:       "Resume license",
	Description: "Resumes a suspended license after the user confirms." + writeSentence,
	Input:       licenseWriteInput,
	Required:    []string{"license"},
	Result:      []string{"status", "confirmationId", "target", "summary", "response"},
}

func resumeLicense(ctx context.Context, c *Call) (any, error) {
	return c.licenseWrite(ctx, "resume_license", "licenses.resume", "/v1/licenses/%s/resume", "Resume",
		[]string{"its instances work again on their next refresh"}, nil)
}

var rotateLicenseKeySpec = Spec{
	Name:        "rotate_license_key",
	Title:       "Rotate license key",
	Description: "Replaces the key of a license after the user confirms; the new key is never returned." + writeSentence,
	Input:       licenseWriteInput,
	Required:    []string{"license"},
	Result:      []string{"status", "confirmationId", "target", "summary", "response", "next"},
	Destructive: true,
}

func rotateLicenseKey(ctx context.Context, c *Call) (any, error) {
	return c.licenseWrite(ctx, "rotate_license_key", "licenses.rotateKey", "/v1/licenses/%s/rotate-key", "Rotate the key of",
		[]string{"the current key stops working for new activations; active instances keep working", "the new key is not shown here"},
		func(response map[string]any) []Next { return sendKeyNext(licenseOf(response)) })
}

var deactivateActivationSpec = Spec{
	Name:        "deactivate_activation",
	Title:       "Deactivate activation",
	Description: "Deactivates an instance of a license after the user confirms, for a lost or replaced machine." + writeSentence,
	Input: map[string]any{
		"activation":     StringArg("Required. Activation id, like act_01J..."),
		"confirmationId": StringArg(confirmationArg),
	},
	Required: []string{"activation"},
	Result:   []string{"status", "confirmationId", "target", "summary", "response"},
}

func deactivateActivation(ctx context.Context, c *Call) (any, error) {
	if result, handled, err := c.Resume(ctx, "deactivate_activation"); handled {
		return result, err
	}
	id := c.Args.ID("activation")
	conn, err := c.open(ctx, "activation")
	if err != nil {
		return nil, err
	}
	return c.propose(ctx, conn, write{
		tool: "deactivate_activation", operationID: "activations.deactivate", method: http.MethodPost,
		path: escaped("/v1/activations/%s/deactivate", id), resource: id,
		summary: "Deactivate activation " + id,
		effects: []string{"the instance stops refreshing its license; its place is freed now, or when its document expires if the plan holds places until then"},
	})
}

func typedFor(w write) string {
	if w.irreversible {
		return w.resource
	}
	return ""
}
