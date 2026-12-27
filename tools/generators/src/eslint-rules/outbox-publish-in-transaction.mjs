import { memberName, typesOf } from './prisma-access.mjs';

const PUBLISH_METHODS = new Set(['publish', 'publishAll']);
const TRANSACTION_OWNERS = new Set(['TransactionPort', 'PrismaService']);
const PUBLISHERS = new Set(['EventPublisherPort', 'OutboxPublisher']);

function isMethodCall(node) {
  return node?.type === 'CallExpression' && node.callee.type === 'MemberExpression';
}

export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      outsideTransaction:
        'The event must commit with the state change. Publish inside the callback of transaction().',
    },
  },
  create(context) {
    const { typeNameOf } = typesOf(context, 'outbox-publish-in-transaction');

    function isTransaction(call) {
      return (
        isMethodCall(call) &&
        memberName(call.callee) === 'transaction' &&
        TRANSACTION_OWNERS.has(typeNameOf(call.callee.object))
      );
    }

    function runsInTransaction(node) {
      for (let current = node; current.parent; current = current.parent) {
        if (isTransaction(current.parent) && current.parent.arguments.includes(current))
          return true;
      }
      return false;
    }

    return {
      CallExpression(node) {
        if (!isMethodCall(node) || !PUBLISH_METHODS.has(memberName(node.callee))) return;
        if (!PUBLISHERS.has(typeNameOf(node.callee.object)) || runsInTransaction(node)) return;
        context.report({ node, messageId: 'outsideTransaction' });
      },
    };
  },
};
