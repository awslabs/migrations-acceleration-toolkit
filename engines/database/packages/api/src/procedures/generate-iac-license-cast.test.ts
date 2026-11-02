/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Type-checks the `licenseModel` expressions `cdkLicenseModelExpression` emits
 * into the generated CDK stack.
 *
 * SQL Server BYOM has no `rds.LicenseModel` member — CDK's enum predates RDS
 * BYOM — so it is emitted as a type assertion on the raw CloudFormation value.
 * The concern with that form is whether TypeScript accepts asserting a string
 * literal to a string enum (TS2352 rejects assertions between unrelated types),
 * because if it does not, every SQL Server BYOM project fails at `synth`.
 *
 * `aws-cdk-lib` is not a dependency of this workspace and must not become one
 * (engines/database resolves everything from its own node_modules), so this
 * compiles each expression against a local mirror of the enum — same shape, same
 * assignability rules — using the TypeScript compiler API with an in-memory
 * host. That checks the one property the generated file depends on: that the
 * assertion form is legal TypeScript.
 */
import { describe, expect, it } from 'vitest';
import ts from 'typescript';

/** Mirrors `aws-cdk-lib/aws-rds`'s `LicenseModel` (a string enum). */
const CDK_ENUM_MIRROR = `
declare namespace rds {
  enum LicenseModel {
    LICENSE_INCLUDED = 'license-included',
    BRING_YOUR_OWN_LICENSE = 'bring-your-own-license',
    GENERAL_PUBLIC_LICENSE = 'general-public-license',
  }
}
`;

/**
 * Compile `const licenseModel: rds.LicenseModel = <expression>` for each
 * expression and return the resulting type errors, keyed by expression.
 *
 * All expressions share one program: creating a `ts.Program` loads the real
 * `lib.d.ts`, which costs a couple of seconds, so one per assertion pushed the
 * file past the default test timeout under parallel load.
 */
function typeCheckAll(expressions: string[]): Map<string, string[]> {
  const fileName = 'main.ts';
  const header = `${CDK_ENUM_MIRROR}`;
  const headerLines = header.split('\n').length;
  const body = expressions
    .map(
      (expr, i) =>
        `const licenseModel${i}: rds.LicenseModel = ${expr};\nvoid licenseModel${i};`,
    )
    .join('\n');
  const contents = `${header}${body}\n`;

  const options: ts.CompilerOptions = {
    strict: true,
    noEmit: true,
    target: ts.ScriptTarget.ES2022,
  };

  const source = ts.createSourceFile(
    fileName,
    contents,
    ts.ScriptTarget.ES2022,
    true,
  );
  // Real lib.d.ts, virtual main.ts: the globals have to resolve or every
  // built-in type is reported missing and drowns the diagnostic we care about.
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (name, languageVersion, ...rest) =>
    name === fileName ? source : getSourceFile(name, languageVersion, ...rest);
  const fileExists = host.fileExists.bind(host);
  host.fileExists = (name) => name === fileName || fileExists(name);
  const readFile = host.readFile.bind(host);
  host.readFile = (name) => (name === fileName ? contents : readFile(name));
  host.writeFile = () => undefined;

  const program = ts.createProgram([fileName], options, host);
  const byExpression = new Map<string, string[]>(
    expressions.map((expr) => [expr, [] as string[]]),
  );

  for (const d of ts.getPreEmitDiagnostics(program)) {
    if (d.file?.fileName !== fileName || d.start === undefined) continue;
    const line = d.file.getLineAndCharacterOfPosition(d.start).line;
    // Two emitted lines per expression, after the enum mirror.
    const index = Math.floor((line - (headerLines - 1)) / 2);
    const expr = expressions[index];
    if (!expr) continue;
    byExpression
      .get(expr)
      ?.push(
        `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`,
      );
  }
  return byExpression;
}

describe('generated licenseModel expressions', () => {
  const BYOM_CAST = "'bring-your-own-media' as rds.LicenseModel";
  const LI = 'rds.LicenseModel.LICENSE_INCLUDED';
  const BYOL = 'rds.LicenseModel.BRING_YOUR_OWN_LICENSE';
  // The shape the EJS escaping bug produced: `&#39;...&#39;` parses as an
  // identifier sequence, so it survives a parse-only check but not a type check.
  const ESCAPED = 'bringYourOwnMedia as rds.LicenseModel';

  const results = typeCheckAll([BYOM_CAST, LI, BYOL, ESCAPED]);

  it('accepts the BYOM assertion on the raw CloudFormation value', () => {
    // The reviewed concern was TS2352 ("Conversion of type ... may be a
    // mistake"). It does not apply: a string literal is comparable to a string
    // enum's underlying type, so the assertion is legal — verified here, and
    // against the real aws-cdk-lib enum outside this workspace.
    expect(results.get(BYOM_CAST)).toEqual([]);
  });

  it('accepts the enum members used for License Included and BYOL', () => {
    expect(results.get(LI)).toEqual([]);
    expect(results.get(BYOL)).toEqual([]);
  });

  it('would reject a bare unquoted value, the shape EJS escaping produced', () => {
    expect(results.get(ESCAPED)?.length ?? 0).toBeGreaterThan(0);
  });
});
