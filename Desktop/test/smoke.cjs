const { app } = require('electron');
const { writeFile } = require('node:fs/promises');
const path = require('node:path');
const { exerciseWorkspace, isPluginPage, until } = require('./workspace-flow.cjs');

app.once('browser-window-created', (_event, browser) => {
  browser.webContents.once('did-finish-load', () => {
    const editor = browser.contentView.children.find(child => child.webContents && child.webContents !== browser.webContents).webContents;
    editor.debugger.attach();
    const directory = process.env.MDAI_SMOKE_DIRECTORY;
    void exerciseWorkspace({
      directory,
      shell: script => browser.webContents.executeJavaScript(script),
      editor: script => editor.executeJavaScript(script),
      sendInput: params => editor.debugger.sendCommand('Input.dispatchMouseEvent', params),
      pluginPage: async id => {
        const contents = await until(`The ${id} plugin did not open`, () => browser.contentView.children
          .map(child => child.webContents).find(contents => contents && !contents.isDestroyed() &&
            isPluginPage(id, contents.getURL(), contents.getTitle())));
        return script => contents.executeJavaScript(script);
      },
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
