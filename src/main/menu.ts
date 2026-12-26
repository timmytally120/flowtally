import { app, dialog, Menu, type MenuItemConstructorOptions } from 'electron';
import { APP_NAME } from '../shared/app-info';

export interface MenuActions {
  openLogs(): void;
  saveReport(): void;
}

function showAbout(): void {
  if (process.platform === 'darwin') {
    app.showAboutPanel();
    return;
  }
  const v = process.versions;
  void dialog.showMessageBox({
    type: 'info',
    title: `About ${APP_NAME}`,
    message: `${APP_NAME} ${app.getVersion()}`,
    detail: `Electron ${v.electron} · Chrome ${v.chrome} · Node ${v.node}\nOpen source, MIT licence.`,
  });
}

/**
 * The application menu, built from roles (it replaces Electron's default menu, whose Help items
 * link to electronjs.org). Reload and developer tools only in unpackaged builds.
 */
export function installAppMenu(actions: MenuActions): void {
  const mac = process.platform === 'darwin';
  app.setAboutPanelOptions({
    applicationName: APP_NAME,
    applicationVersion: app.getVersion(),
    copyright: 'Flowtally contributors, MIT licence',
  });
  const view: MenuItemConstructorOptions[] = [
    { role: 'resetZoom' },
    { role: 'zoomIn' },
    { role: 'zoomOut' },
    { type: 'separator' },
    { role: 'togglefullscreen' },
  ];
  if (!app.isPackaged) {
    view.push({ type: 'separator' }, { role: 'reload' }, { role: 'toggleDevTools' });
  }
  const template: MenuItemConstructorOptions[] = [
    ...(mac ? [{ role: 'appMenu' as const }] : []),
    { label: 'File', submenu: [mac ? { role: 'close' } : { role: 'quit' }] },
    { role: 'editMenu' },
    { label: 'View', submenu: view },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        { label: 'Open logs folder', click: () => actions.openLogs() },
        { label: 'Save issue report…', click: () => actions.saveReport() },
        ...(mac
          ? []
          : [{ type: 'separator' as const }, { label: `About ${APP_NAME}`, click: showAbout }]),
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
