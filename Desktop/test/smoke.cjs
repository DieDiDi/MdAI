const { app } = require('electron');
const { writeFile } = require('node:fs/promises');
const path = require('node:path');
const { exerciseWorkspace } = require('./workspace-flow.cjs');

app.once('browser-window-created', (_event, browser) => {
  browser.webContents.once('did-finish-load', () => {
    const editor = browser.contentView.children.find(child => child.webContents && child.webContents !== browser.webContents).webContents;
    const directory = process.env.MDAI_SMOKE_DIRECTORY;
    void exerciseWorkspace({
      directory,
      shell: script => browser.webContents.executeJavaScript(script),
      editor: script => editor.executeJavaScript(script),
    }).then(async () => {
      await writeFile(path.join(directory, 'verified.txt'), process.platform);
      app.quit();
    }).catch(error => {
      console.error(error);
      app.exit(1);
    });
  });
});
require('./main.cjs');
