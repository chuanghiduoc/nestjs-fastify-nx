import {
  GraphQLError,
  Kind,
  type ASTVisitor,
  type DocumentNode,
  type SelectionSetNode,
  type ValidationContext,
  type ValidationRule,
} from 'graphql';

export interface SelectionLimits {
  readonly maxSelections: number;
  readonly maxAliases: number;
}

function exceededLimit(document: DocumentNode, limits: SelectionLimits): string | undefined {
  const fragments = new Map<string, SelectionSetNode>();
  const pending: SelectionSetNode[] = [];
  for (const definition of document.definitions) {
    if (definition.kind === Kind.FRAGMENT_DEFINITION) {
      fragments.set(definition.name.value, definition.selectionSet);
    } else if (definition.kind === Kind.OPERATION_DEFINITION) {
      pending.push(definition.selectionSet);
    }
  }

  let selections = 0;
  let aliases = 0;
  for (let selectionSet = pending.pop(); selectionSet; selectionSet = pending.pop()) {
    for (const selection of selectionSet.selections) {
      selections += 1;
      if (selections > limits.maxSelections) {
        return `Query expands to more than ${limits.maxSelections} selections.`;
      }
      if (selection.kind === Kind.FIELD && selection.alias) {
        aliases += 1;
        if (aliases > limits.maxAliases) {
          return `Query uses more than ${limits.maxAliases} aliases.`;
        }
      }
      const nested =
        selection.kind === Kind.FRAGMENT_SPREAD
          ? fragments.get(selection.name.value)
          : selection.selectionSet;
      if (nested) pending.push(nested);
    }
  }
  return undefined;
}

export function createSelectionLimitRule(limits: SelectionLimits): ValidationRule {
  return (context: ValidationContext): ASTVisitor => ({
    Document(document) {
      const message = exceededLimit(document, limits);
      if (message) context.reportError(new GraphQLError(message));
    },
  });
}
