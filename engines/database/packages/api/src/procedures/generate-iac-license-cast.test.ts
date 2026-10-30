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

/** Compile `licenseModel: <expression>` and return any type errors. */
function typeCheck(expression: string): string[] {
  const fileName = 'main.ts';
  const contents = `${CDK_ENUM_MIRROR}
const licenseModel: rds.LicenseModel = ${expression};
void licenseModel;
`;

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
  return ts
    .getPreEmitDiagnostics(program)
    .filter((d) => d.file?.fileName === fileName)
    .map(
      (d) =>
        `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`,
    );
}

describe('generated licenseModel expressions', () => {
  it('accepts the BYOM assertion on the raw CloudFormation value', () => {
    // The reviewed concern was TS2352 ("Conversion of type ... may be a
    // mistake"). It does not apply: a string literal is comparable to a string
    // enum's underlying type, so the assertion is legal — verified here, and
    // against the real aws-cdk-lib enum outside this workspace.
    expect(typeCheck("'bring-your-own-media' as rds.LicenseModel")).toEqual([]);
  });

  it('accepts the enum members used for License Included and BYOL', () => {
    expect(typeCheck('rds.LicenseModel.LICENSE_INCLUDED')).toEqual([]);
    expect(typeCheck('rds.LicenseModel.BRING_YOUR_OWN_LICENSE')).toEqual([]);
  });

  it('would reject a bare unquoted value, the shape EJS escaping produced', () => {
    // Guards the sibling bug: `<%= %>` rendered `&#39;bring-your-own-media&#39;`,
    // which parses but does not type-check. If the template ever reverts to the
    // escaping tag, this is the signal the parse-only smoke test misses.
    expect(
      typeCheck('bringYourOwnMedia as rds.LicenseModel').length,
    ).toBeGreaterThan(0);
  });
});
