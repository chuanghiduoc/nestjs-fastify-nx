type Schema = Record<string, unknown>;

const TEXT = { type: 'string' };
const FLAG = { type: 'boolean' };
const TIME = { type: 'string', format: 'date-time' };
const PERMISSIONS = {
  type: 'object',
  additionalProperties: { type: 'array', items: TEXT },
};

const componentOf = (name: string): Schema => ({ $ref: `#/components/schemas/${name}` });
const listOf = (items: Schema): Schema => ({ type: 'array', items });

function objectOf(required: Record<string, Schema>, optional: Record<string, Schema> = {}): Schema {
  return {
    type: 'object',
    properties: { ...required, ...optional },
    required: Object.keys(required),
  };
}

const ROLE = objectOf(
  { id: TEXT, organizationId: TEXT, role: TEXT, permission: PERMISSIONS, createdAt: TIME },
  { updatedAt: { ...TIME, nullable: true } },
);
const MEMBER_WITH_USER = {
  allOf: [
    componentOf('Member'),
    objectOf({
      user: objectOf({ id: TEXT, name: TEXT, email: TEXT }, { image: { ...TEXT, nullable: true } }),
    }),
  ],
};

export const ORGANIZATION_RESULTS: readonly (readonly ['get' | 'post', string, Schema])[] = [
  ['post', '/organization/cancel-invitation', componentOf('Invitation')],
  ['get', '/organization/list-invitations', listOf(componentOf('Invitation'))],
  ['post', '/organization/check-slug', objectOf({ status: FLAG })],
  ['post', '/organization/leave', componentOf('Member')],
  [
    'get',
    '/organization/list-members',
    objectOf({ members: listOf(MEMBER_WITH_USER), total: { type: 'integer' } }),
  ],
  ['get', '/organization/get-active-member-role', objectOf({ role: TEXT })],
  [
    'post',
    '/organization/create-role',
    objectOf({ success: FLAG, roleData: ROLE, statements: PERMISSIONS }),
  ],
  ['post', '/organization/delete-role', objectOf({ success: FLAG })],
  ['get', '/organization/list-roles', listOf(ROLE)],
  ['get', '/organization/get-role', ROLE],
  ['post', '/organization/update-role', objectOf({ success: FLAG, roleData: ROLE })],
];
