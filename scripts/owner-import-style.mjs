import { existsSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';

const inside = (file, root) => file === root || file.startsWith(root + sep);

export function ownerImportStyle({ root, sourceRootFor, paths }) {
  const aliases = Object.entries(paths)
    .filter(([alias]) => alias.endsWith('/*'))
    .map(([alias, [target]]) => [alias.slice(0, -1), resolve(root, target.slice(0, -1))])
    .sort(([a], [b]) => b.length - a.length);

  return {
    rules: {
      style: {
        meta: {
          schema: [],
          messages: {
            prefix: 'Use {{prefix}} for this import.',
            alias: 'Use the owner alias or a public package entrypoint.',
          },
        },
        create(context) {
          const filename = resolve(root, context.filename);
          const sourceRoot = sourceRootFor(filename);
          if (!sourceRoot) return {};
          const from = dirname(filename);
          const parent = dirname(from);

          function check(node) {
            if (typeof node?.value !== 'string') return;
            const [specifier] = node.value.split('?');
            const isRelative = /^\.{1,2}(?:\/|$)/.test(specifier);
            const alias = aliases.find(([prefix]) => specifier.startsWith(prefix));
            if (!isRelative && !alias) return;
            const target = isRelative
              ? resolve(from, specifier)
              : resolve(alias[1], specifier.slice(alias[0].length));
            // A shorthand directory import refers to its index, not to a file beside it.
            const to = ['index.ts', 'index.tsx', 'index.js'].some((name) =>
              existsSync(resolve(target, name)),
            )
              ? target
              : dirname(target);
            const prefix = !inside(to, sourceRoot)
              ? undefined
              : inside(to, from)
                ? './'
                : parent !== sourceRoot && inside(to, parent)
                  ? '../'
                  : undefined;

            if (isRelative && (!prefix || specifier.split('/').slice(1).includes('..'))) {
              context.report({ node, messageId: 'alias' });
            } else if (
              prefix &&
              specifier !== prefix.slice(0, -1) &&
              !specifier.startsWith(prefix)
            ) {
              context.report({ node, messageId: 'prefix', data: { prefix } });
            }
          }

          return {
            ImportDeclaration: (node) => check(node.source),
            ExportNamedDeclaration: (node) => check(node.source),
            ExportAllDeclaration: (node) => check(node.source),
            ImportExpression: (node) => check(node.source),
            TSImportType: (node) => check(node.source ?? node.argument?.literal),
            TSExternalModuleReference: (node) => check(node.expression),
            CallExpression: (node) => {
              if (node.callee.type === 'Identifier' && node.callee.name === 'require') {
                check(node.arguments[0]);
              }
            },
          };
        },
      },
    },
  };
}
