import { memberName, propertyKeyName } from './prisma-access.mjs';

const REQUEST_DECORATORS = new Set(['Req', 'Request']);
const TYPE_WRAPPERS = new Set([
  'TSAsExpression',
  'TSNonNullExpression',
  'TSSatisfiesExpression',
  'ChainExpression',
]);

function isRequestDecorator({ expression }) {
  return expression.type === 'CallExpression' && REQUEST_DECORATORS.has(expression.callee.name);
}

function valueOf(reference) {
  let node = reference;
  while (TYPE_WRAPPERS.has(node.parent.type)) node = node.parent;
  return node;
}

export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      requestUser: 'Read the caller with @CurrentUser() from @nestjs-fastify-nx/infra/auth.',
    },
  },
  create(context) {
    const { sourceCode } = context;

    function checkPattern(pattern) {
      for (const property of pattern.properties) {
        if (property.type !== 'Property' || propertyKeyName(property) !== 'user') continue;
        context.report({ node: property.key, messageId: 'requestUser' });
      }
    }

    function checkUse(identifier) {
      const node = valueOf(identifier);
      const { parent } = node;
      if (parent.type === 'MemberExpression' && parent.object === node) {
        if (memberName(parent) !== 'user') return;
        context.report({ node: parent.property, messageId: 'requestUser' });
        return;
      }
      if (parent.type === 'VariableDeclarator' && parent.init === node) {
        checkBinding(parent.id, parent);
      }
    }

    function checkBinding(binding, owner) {
      if (binding.type === 'ObjectPattern') {
        checkPattern(binding);
        return;
      }
      for (const variable of sourceCode.getDeclaredVariables(owner)) {
        if (variable.name !== binding.name) continue;
        const reads = variable.references.filter((reference) => reference.isRead());
        reads.forEach(({ identifier }) => checkUse(identifier));
      }
    }

    function checkParameters(method) {
      for (const parameter of method.params) {
        if (parameter.decorators?.some(isRequestDecorator)) checkBinding(parameter, method);
      }
    }

    return { 'MethodDefinition > FunctionExpression': checkParameters };
  },
};
