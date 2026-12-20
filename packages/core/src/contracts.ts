import ts from 'typescript';
import type { ContractChange, ExportSignature } from './types.js';
import { collapseWhitespace } from './util.js';

function scriptKind(fileName: string): ts.ScriptKind {
  if (fileName.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (fileName.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (/\.[cm]?js$/.test(fileName)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function modifiers(node: ts.Node): readonly ts.ModifierLike[] {
  return ts.canHaveModifiers(node) ? (ts.getModifiers(node) ?? []) : [];
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  return modifiers(node).some((m) => m.kind === kind);
}

function paramSig(p: ts.ParameterDeclaration): string {
  const rest = p.dotDotDotToken ? '...' : '';
  const optional = p.questionToken || p.initializer ? '?' : '';
  const type = p.type ? `: ${p.type.getText()}` : '';
  return `${rest}${p.name.getText()}${optional}${type}`;
}

type FunctionLike = ts.SignatureDeclarationBase;

function fnParts(node: FunctionLike): NonNullable<ExportSignature['fn']> {
  return {
    params: node.parameters.map((p) => collapseWhitespace(paramSig(p))),
    returns: node.type ? collapseWhitespace(node.type.getText()) : '',
    typeParams: node.typeParameters?.length ? `<${node.typeParameters.map((t) => t.getText()).join(', ')}>` : '',
  };
}

function fnSig(node: FunctionLike): string {
  const async = hasModifier(node, ts.SyntaxKind.AsyncKeyword) ? 'async ' : '';
  const { params, returns, typeParams } = fnParts(node);
  return `${async}${typeParams}(${params.join(', ')})${returns ? `: ${returns}` : ''}`;
}

function unwrap(e: ts.Expression | undefined): ts.Expression | undefined {
  while (e && (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e))) e = e.expression;
  return e;
}

/**
 * A function change is backward compatible when existing parameters are unchanged,
 * every appended parameter is optional (or rest), and return/type parameters are the same.
 */
export function isCompatibleFunctionChange(before: ExportSignature, after: ExportSignature): boolean {
  if (!before.fn || !after.fn) return false;
  const a = before.fn;
  const b = after.fn;
  if (a.returns !== b.returns || a.typeParams !== b.typeParams) return false;
  if (b.params.length < a.params.length) return false;
  if (!a.params.every((p, i) => p === b.params[i])) return false;
  return b.params.slice(a.params.length).every((p) => p.startsWith('...') || /^[^:]+\?(:|$)/.test(p));
}

function isPrivateMember(m: ts.ClassElement): boolean {
  return (
    hasModifier(m, ts.SyntaxKind.PrivateKeyword) ||
    (m.name !== undefined && ts.isPrivateIdentifier(m.name))
  );
}

function classSig(node: ts.ClassDeclaration | ts.ClassExpression): string {
  const heritage = node.heritageClauses?.map((h) => h.getText()).join(' ') ?? '';
  const typeParams = node.typeParameters?.length ? `<${node.typeParameters.map((t) => t.getText()).join(', ')}>` : '';
  const members: string[] = [];
  for (const m of node.members) {
    if (isPrivateMember(m)) continue;
    const stat = hasModifier(m, ts.SyntaxKind.StaticKeyword) ? 'static ' : '';
    const prot = hasModifier(m, ts.SyntaxKind.ProtectedKeyword) ? 'protected ' : '';
    const ro = hasModifier(m, ts.SyntaxKind.ReadonlyKeyword) ? 'readonly ' : '';
    const prefix = `${prot}${stat}${ro}`;
    if (ts.isConstructorDeclaration(m)) members.push(`constructor${fnSig(m)}`);
    else if (ts.isMethodDeclaration(m)) members.push(`${prefix}${m.name.getText()}${m.questionToken ? '?' : ''}${fnSig(m)}`);
    else if (ts.isPropertyDeclaration(m))
      members.push(`${prefix}${m.name.getText()}${m.questionToken ? '?' : ''}${m.type ? `: ${m.type.getText()}` : ''}`);
    else if (ts.isGetAccessorDeclaration(m)) members.push(`${prefix}get ${m.name.getText()}${fnSig(m)}`);
    else if (ts.isSetAccessorDeclaration(m)) members.push(`${prefix}set ${m.name.getText()}${fnSig(m)}`);
    else if (ts.isIndexSignatureDeclaration(m)) members.push(m.getText());
  }
  members.sort();
  return `class${typeParams}${heritage ? ` ${heritage}` : ''} { ${members.join('; ')} }`;
}

function valueSig(expr: ts.Expression | undefined): { kind: string; signature: string } {
  if (!expr) return { kind: 'variable', signature: 'unknown' };
  let e = expr;
  while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e)) e = e.expression;
  if (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) return { kind: 'function', signature: fnSig(e) };
  if (ts.isClassExpression(e)) return { kind: 'class', signature: classSig(e) };
  if (ts.isIdentifier(e)) return { kind: 'alias', signature: `= ${e.text}` };
  if (ts.isObjectLiteralExpression(e)) {
    const keys = e.properties.map((p) => (p.name ? p.name.getText() : p.getText())).sort();
    return { kind: 'object', signature: `{ ${keys.join(', ')} }` };
  }
  return { kind: 'variable', signature: `: ${valueType(e)}` };
}

/**
 * Type a value's consumers rely on, inferred from its initializer. Changing `30` to `60 * 24`
 * keeps the contract (a number); changing it to `'30'` does not. Opaque expressions (calls,
 * `new`, ...) are all `unknown`, so only a change of what can be inferred counts.
 */
function valueType(expr: ts.Expression): string {
  let e = expr;
  while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isNonNullExpression(e)) e = e.expression;
  if (ts.isNumericLiteral(e)) return 'number';
  if (ts.isBigIntLiteral(e)) return 'bigint';
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e) || ts.isTemplateExpression(e)) return 'string';
  if (e.kind === ts.SyntaxKind.TrueKeyword || e.kind === ts.SyntaxKind.FalseKeyword) return 'boolean';
  if (e.kind === ts.SyntaxKind.NullKeyword) return 'null';
  if (ts.isArrayLiteralExpression(e)) return 'array';
  if (ts.isRegularExpressionLiteral(e)) return 'RegExp';
  if (ts.isPrefixUnaryExpression(e)) {
    if (e.operator === ts.SyntaxKind.ExclamationToken) return 'boolean';
    const inner = valueType(e.operand);
    return inner === 'bigint' ? 'bigint' : 'number';
  }
  if (ts.isBinaryExpression(e)) {
    const op = e.operatorToken.kind;
    const left = valueType(e.left);
    const right = valueType(e.right);
    if (op === ts.SyntaxKind.PlusToken) {
      if (left === 'string' || right === 'string') return 'string';
      return left === right ? left : 'unknown';
    }
    const arithmetic = [ts.SyntaxKind.MinusToken, ts.SyntaxKind.AsteriskToken, ts.SyntaxKind.SlashToken, ts.SyntaxKind.PercentToken, ts.SyntaxKind.AsteriskAsteriskToken];
    if (arithmetic.includes(op)) return left === 'bigint' && right === 'bigint' ? 'bigint' : 'number';
    const comparison = [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken, ts.SyntaxKind.LessThanToken, ts.SyntaxKind.GreaterThanToken, ts.SyntaxKind.LessThanEqualsToken, ts.SyntaxKind.GreaterThanEqualsToken];
    if (comparison.includes(op)) return 'boolean';
    return left === right ? left : 'unknown';
  }
  return 'unknown';
}

/** Public surface of a module: every exported symbol and a normalized signature. */
export function extractExports(content: string, fileName: string): Map<string, ExportSignature> {
  const sf = ts.createSourceFile(fileName, content, ts.ScriptTarget.Latest, true, scriptKind(fileName));
  const out = new Map<string, ExportSignature>();
  const add = (name: string, kind: string, signature: string, fn?: FunctionLike) =>
    out.set(name, { name, kind, signature: collapseWhitespace(signature), ...(fn ? { fn: fnParts(fn) } : {}) });
  const fnOf = (e: ts.Expression | undefined): FunctionLike | undefined => {
    const u = unwrap(e);
    return u && (ts.isArrowFunction(u) || ts.isFunctionExpression(u)) ? u : undefined;
  };

  const overloads = new Map<string, string[]>();
  const exported = (n: ts.Node) => hasModifier(n, ts.SyntaxKind.ExportKeyword);
  const nameOf = (n: ts.Node & { name?: ts.Node | undefined }) =>
    hasModifier(n, ts.SyntaxKind.DefaultKeyword) ? 'default' : (n.name?.getText() ?? 'default');

  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && exported(st)) {
      // Overloads: the public contract is the list of overload signatures,
      // not the implementation signature.
      const name = nameOf(st);
      const list = overloads.get(name);
      if (!st.body) {
        const next = [...(list ?? []), fnSig(st)];
        overloads.set(name, next);
        add(name, 'function', next.join(' | '));
      } else if (!list) {
        add(name, 'function', fnSig(st), st);
      }
    } else if (ts.isClassDeclaration(st) && exported(st)) {
      add(nameOf(st), 'class', classSig(st));
    } else if (ts.isInterfaceDeclaration(st) && exported(st)) {
      add(st.name.text, 'interface', st.getText().replace(/^export\s+(declare\s+)?/, ''));
    } else if (ts.isTypeAliasDeclaration(st) && exported(st)) {
      add(st.name.text, 'type', st.getText().replace(/^export\s+(declare\s+)?/, ''));
    } else if (ts.isEnumDeclaration(st) && exported(st)) {
      add(st.name.text, 'enum', st.getText().replace(/^export\s+(declare\s+)?/, ''));
    } else if (ts.isModuleDeclaration(st) && exported(st)) {
      add(st.name.getText(), 'namespace', 'namespace');
    } else if (ts.isVariableStatement(st) && exported(st)) {
      for (const decl of st.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name)) {
          for (const el of decl.name.elements) if (!ts.isOmittedExpression(el)) add(el.name.getText(), 'variable', 'destructured');
          continue;
        }
        if (decl.type) add(decl.name.text, 'variable', `: ${decl.type.getText()}`);
        else {
          const v = valueSig(decl.initializer);
          add(decl.name.text, v.kind, v.signature, fnOf(decl.initializer));
        }
      }
    } else if (ts.isExportAssignment(st)) {
      const v = valueSig(st.expression);
      add(st.isExportEquals ? 'export=' : 'default', v.kind, v.signature, fnOf(st.expression));
    } else if (ts.isExportDeclaration(st)) {
      const from = st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier) ? st.moduleSpecifier.text : undefined;
      const typeOnly = st.isTypeOnly ? 'type ' : '';
      if (!st.exportClause) {
        add(`* from ${from}`, 're-export', `${typeOnly}* from ${from}`);
      } else if (ts.isNamespaceExport(st.exportClause)) {
        add(st.exportClause.name.text, 're-export', `${typeOnly}* as ${st.exportClause.name.text} from ${from}`);
      } else {
        for (const el of st.exportClause.elements) {
          const local = el.propertyName?.getText() ?? el.name.text;
          add(el.name.text, from ? 're-export' : 'alias', `${typeOnly}${local}${from ? ` from ${from}` : ''}`);
        }
      }
    } else if (ts.isExpressionStatement(st) && ts.isBinaryExpression(st.expression) && st.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      // CommonJS: module.exports = ..., exports.x = ..., module.exports.x = ...
      const left = st.expression.left.getText();
      const right = st.expression.right;
      const named = /^(?:module\.)?exports\.([A-Za-z_$][\w$]*)$/.exec(left);
      if (named) {
        const v = valueSig(right);
        add(named[1]!, v.kind, v.signature);
      } else if (left === 'module.exports') {
        if (ts.isObjectLiteralExpression(right)) {
          for (const p of right.properties) {
            if (!p.name) continue;
            const v = ts.isPropertyAssignment(p) ? valueSig(p.initializer) : ts.isMethodDeclaration(p) ? { kind: 'function', signature: fnSig(p) } : { kind: 'alias', signature: `= ${p.name.getText()}` };
            add(p.name.getText(), v.kind, v.signature);
          }
        } else {
          const v = valueSig(right);
          add('export=', v.kind, v.signature);
        }
      }
    }
  }
  return out;
}

/** Compares the public surface of a file before and after a change. */
export function diffContracts(file: string, before: string | undefined, after: string | undefined): ContractChange[] {
  const old = before !== undefined ? extractExports(before, file) : new Map<string, ExportSignature>();
  const cur = after !== undefined ? extractExports(after, file) : new Map<string, ExportSignature>();
  const changes: ContractChange[] = [];

  for (const [name, o] of old) {
    const n = cur.get(name);
    if (!n) changes.push({ file, symbol: name, symbolKind: o.kind, change: 'removed', before: o.signature });
    else if (n.signature !== o.signature || n.kind !== o.kind)
      changes.push({
        file,
        symbol: name,
        symbolKind: n.kind,
        change: 'changed',
        before: o.signature,
        after: n.signature,
        ...(isCompatibleFunctionChange(o, n) ? { compatible: true } : {}),
      });
  }
  for (const [name, n] of cur) {
    if (!old.has(name)) changes.push({ file, symbol: name, symbolKind: n.kind, change: 'added', after: n.signature });
  }
  return changes;
}
