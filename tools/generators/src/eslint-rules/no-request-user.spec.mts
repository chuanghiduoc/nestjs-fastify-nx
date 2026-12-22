import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import rule from './no-request-user.mjs';

function controller(parameter: string, body: string): string {
  return `class C { list(${parameter}) { ${body} } }`;
}

const errors = [{ messageId: 'requestUser' }];

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run(
  'libs-groups/no-request-user',
  rule,
  {
    valid: [
      {
        name: 'another field of the request',
        code: controller('@Req() req: FastifyRequest', 'const { ip } = req; return [ip, req.url];'),
      },
      {
        name: 'the caller from its decorator',
        code: controller('@CurrentUser() user: AuthenticatedSession', 'return user.id;'),
      },
      {
        name: 'a user field of another parameter',
        code: controller('@Req() req: FastifyRequest, @Body() body: Dto', 'return body.user;'),
      },
      {
        name: 'a shadowed name',
        code: controller('@Req() req: FastifyRequest', 'return rows.map((req) => req.user);'),
      },
    ],
    invalid: [
      {
        name: 'a member',
        code: controller('@Req() req: AuthenticatedRequest', 'return req.user.id;'),
        errors,
      },
      {
        name: 'an optional member of @Request()',
        code: controller('@Request() request: R', "return request?.['user'];"),
        errors,
      },
      {
        name: 'a member behind a type assertion',
        code: controller('@Req() req: FastifyRequest', 'return (req as unknown as R).user;'),
        errors,
      },
      {
        name: 'a member inside a callback',
        code: controller('@Req() req: R', 'return this.run(() => req.user);'),
        errors,
      },
      {
        name: 'destructuring',
        code: controller('@Req() req: R', 'const { user: caller } = req; return caller;'),
        errors,
      },
      {
        name: 'a destructured parameter',
        code: controller('@Req() { user }: R', 'return user;'),
        errors,
      },
      {
        name: 'another name for the request',
        code: controller('@Req() req: R', 'const raw = req as R; return raw.user;'),
        errors,
      },
    ],
  },
);
