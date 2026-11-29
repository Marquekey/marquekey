package mcp

import (
	"slices"
	"testing"

	"github.com/marquekey/marquekey/apps/cli/internal/api"
)

func TestEveryPolicyOfTheAPIIsClassifiedForTheCredentialsOfTheCLI(t *testing.T) {
	document, err := api.LoadDocument()
	if err != nil {
		t.Fatal(err)
	}
	for _, operation := range document.Operations() {
		lists := 0
		for _, list := range [][]string{api.DashboardPolicies, bearerPolicies, foreignCredentialPolicies} {
			if slices.Contains(list, operation.AuthPolicy) {
				lists++
			}
		}
		if lists != 1 {
			t.Errorf("%s: policy %q is in %d of the lists of dashboard-only, CLI bearer and foreign credential", operation.OperationID, operation.AuthPolicy, lists)
		}
	}
}

func TestOperatorOperationsAreDashboardOnly(t *testing.T) {
	document, err := api.LoadDocument()
	if err != nil {
		t.Fatal(err)
	}
	marked := 0
	for _, operation := range document.Operations() {
		isOperator := operation.AuthPolicy == "requireOperator" || operation.AuthPolicy == "requireOperatorOrToken"
		if isOperator && !operation.DashboardOnly() {
			t.Errorf("%s rejects the bearer of the CLI and is not marked dashboardOnly", operation.OperationID)
		}
		if isOperator {
			marked++
		}
	}
	if marked == 0 {
		t.Fatal("the document has no operator operations")
	}
}

func TestOperationsOfAnInstanceOrAResellerExchangeAreNotOfferedByTheMCP(t *testing.T) {
	session := connectClient(t, newTestServer(t, newHarness(t), Options{}), nil)
	_, found := callTool(t, session, "search_operations", map[string]any{"query": "instance refresh"})
	for _, operation := range dig(found, "result", "operations").([]any) {
		if id := dig(operation, "operationId"); id == "instance.refresh" {
			t.Fatalf("search offers %v", id)
		}
	}
	for _, id := range []string{"instance.refresh", "instance.artifactDownload", "resellerExchange.certificate"} {
		for _, tool := range []string{"describe_operation", "call_operation", "read_operation"} {
			_, envelope := callTool(t, session, tool, map[string]any{"operationId": id})
			if dig(envelope, "error", "code") != "operation_not_available_in_mcp" {
				t.Errorf("%s %s = %v", tool, id, envelope)
			}
		}
	}
}

func TestTheOperationsTheDocsCallDashboardOnlyAreDashboardOnly(t *testing.T) {
	document, err := api.LoadDocument()
	if err != nil {
		t.Fatal(err)
	}
	named := []string{"products.goLive", "apiKeys.create", "invitations.create", "users.update", "users.remove", "testData.purge", "roots.create", "issuers.rotate"}
	found := 0
	for _, operation := range document.Operations() {
		if !slices.Contains(named, operation.OperationID) {
			continue
		}
		found++
		if !operation.DashboardOnly() {
			t.Errorf("%s is named dashboard-only in mcp/getting-started but the MCP can call it", operation.OperationID)
		}
	}
	if found != len(named) {
		t.Fatalf("found %d of the %d operations the page names", found, len(named))
	}
}
