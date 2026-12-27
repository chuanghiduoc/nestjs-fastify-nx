import { accessorOf } from './prisma-access.mjs';
import { createQueryVisitor } from './prisma-queries.mjs';
import { loadPrismaSchema } from './prisma-schema.mjs';
import { TABLE_GRANTS, TABLE_OWNERS } from './table-ownership.map.mjs';

const GRANT_HINT =
  'Add a named grant to TABLE_GRANTS in tools/generators/src/eslint-rules/table-ownership.map.mjs, or ask the owner through its context.';

const messages = {
  foreignModel: `"{{accessor}}" reads table "{{table}}", which "{{owner}}" owns. ${GRANT_HINT}`,
  foreignRelation: `"{{accessor}}" follows relation "{{field}}" into table "{{table}}", which "{{owner}}" owns. ${GRANT_HINT}`,
  foreignTable: `"{{accessor}}" reads table "{{table}}" in SQL, which "{{owner}}" owns. ${GRANT_HINT}`,
  foreignWrite:
    '"{{accessor}}" writes table "{{table}}" or passes its query on. Only the owner "{{owner}}" writes this table, and no grant can permit it. Send a command to the owner, or publish a domain event that the owner handles.',
  unreadableQuery:
    'Lint cannot read which table this query uses. Write the name of the model or the relation in the query, and write SQL as a template.',
};
const READ_MESSAGES = {
  model: 'foreignModel',
  relation: 'foreignRelation',
  table: 'foreignTable',
};

export function createTableOwnershipRule({ models, owners, grants }) {
  const unowned = [...models.keys()].filter((model) => !owners[model]);
  if (unowned.length > 0) {
    throw new Error(`Prisma models without an owner in TABLE_OWNERS: ${unowned.join(', ')}`);
  }
  const modelByTable = new Map([...models].map(([model, { table }]) => [table, model]));

  function isPermitted(accessor, model, mode) {
    if (owners[model] === accessor) return true;
    const isGranted = grants.some((entry) => entry.accessor === accessor && entry.model === model);
    return mode === 'read' && isGranted;
  }

  return {
    meta: { type: 'problem', schema: [], messages },
    create(context) {
      const accessor = accessorOf(context.filename);
      if (!accessor) return {};

      return createQueryVisitor({
        context,
        ruleName: 'prisma-table-ownership',
        models,
        onAccess(access) {
          const model = access.model ?? modelByTable.get(access.table);
          if (!model || isPermitted(accessor, model, access.mode)) return;
          const { kind, node, table, field, mode } = access;
          context.report({
            node,
            messageId: mode === 'write' ? 'foreignWrite' : READ_MESSAGES[kind],
            data: { accessor, table, field, owner: owners[model] },
          });
        },
        onUnreadable: (node) => context.report({ node, messageId: 'unreadableQuery' }),
      });
    },
  };
}

export default createTableOwnershipRule({
  models: loadPrismaSchema(),
  owners: TABLE_OWNERS,
  grants: TABLE_GRANTS,
});
