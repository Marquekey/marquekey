import type { ExtractedMessage, ExtractorType } from "@lingui/conf";
import { generateMessageId } from "@lingui/message-utils/generateMessageId";
import ts from "typescript";

const DEFINE_MESSAGE_FILES = /(^|\/)(apps\/api|apps\/root|packages\/platform)\/src\/.*\.ts$/;

function literalText(node: ts.Expression | undefined, filename: string, line: number): string | undefined {
  if (node === undefined) {
    return undefined;
  }
  if (ts.isStringLiteralLike(node)) {
    return node.text;
  }
  throw new Error(`${filename}:${line}: defineMessage only accepts string literals`);
}

function extractDefineMessages(filename: string, code: string): ExtractedMessage[] {
  const source = ts.createSourceFile(filename, code, ts.ScriptTarget.Latest, true);
  const messages: ExtractedMessage[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "defineMessage") {
      const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
      const [messageArg, contextArg] = node.arguments;
      const message = literalText(messageArg, filename, line);
      if (message === undefined) {
        throw new Error(`${filename}:${line}: defineMessage needs a message`);
      }
      const context = literalText(contextArg, filename, line);
      messages.push({ id: generateMessageId(message, context), message, context, origin: [filename, line] });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return messages;
}

export const defineMessageExtractor: ExtractorType = {
  match: (filename) => DEFINE_MESSAGE_FILES.test(filename) && !filename.endsWith(".test.ts"),
  extract(filename, code, onMessageExtracted) {
    for (const message of extractDefineMessages(filename, code)) {
      onMessageExtracted(message);
    }
  },
};
