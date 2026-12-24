import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('../../web/src/', import.meta.url).pathname;
const sheets = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? sheets(join(dir, entry.name)) : entry.name.endsWith('.css') ? [join(dir, entry.name)] : [],
  );

/**
 * The style sheets of web/src in the order of the page: `styles.css` is imported last (`main.tsx`), after the sheets of
 * the components, so it wins a tie of specificity with them (read in Chrome on the running application:
 * `settings/settings.css` before `styles.css`). A test that puts it first hides the rules of `styles.css` that override
 * a component's.
 */
export const appCss = [
  ...sheets(root)
    .filter((file) => file !== join(root, 'styles.css'))
    .sort(),
  join(root, 'styles.css'),
]
  .map((file) => readFileSync(file, 'utf8'))
  .join('\n');
