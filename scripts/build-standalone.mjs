import { readFile, writeFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const read = (path) => readFile(new URL(path, root), 'utf8');
const [html, css, games, lobby, app] = await Promise.all([
  read('public/index.html'),
  read('public/style.css'),
  read('public/games.js'),
  read('public/lobby.js'),
  read('public/main.js'),
]);

const script = [games, lobby, app].map((source) => source.replace(/^export |^import .*\n/gm, '')).join('\n');
const standalone = html
  .replace('<link rel="stylesheet" href="/style.css">', () => `<style>\n${css}</style>`)
  .replace('    <script type="module" src="/main.js"></script>\n', '')
  .replace('id="share-button" class=', 'id="share-button" hidden class=')
  .replace('class="brand" href="/"', 'class="brand" href="#"')
  .replace('</body>', () => `<script>\n${script}</script>\n  </body>`);

await writeFile(new URL('game-center-demo.html', root), standalone);
