export interface StubbedStatement {
  readonly text: string;
  readonly params: readonly unknown[];
}

export function rawSqlStub() {
  return {
    sql: (text: TemplateStringsArray, ...params: readonly unknown[]) => {
      const statement: StubbedStatement = { text: text.join('?'), params };
      const finished = { build: () => statement };
      return { affectedCount: () => finished, returnsRow: () => finished };
    },
  };
}
