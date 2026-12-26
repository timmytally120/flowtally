import { APP_NAME } from '../../shared/app-info';

/** From this size on, copying and upgrading takes long enough to ask first. */
const LARGE = 500_000_000;

export const asksFirst = (bytes: number): boolean => bytes >= LARGE;

const size = (bytes: number): string =>
  bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`;

export function upgradeQuestion(
  name: string,
  bytes: number,
  startup: boolean,
): { message: string; detail: string } {
  return {
    message: `Upgrade ${name} for this version of ${APP_NAME}?`,
    detail:
      `A copy of the database as it is now is made next to it first, which needs up to ` +
      `${size(bytes)} of disk space. ${APP_NAME} doesn't respond until it is done, which can take ` +
      `a while. Older versions of ${APP_NAME} can't open the upgraded database.` +
      (startup
        ? `\n\nQuit leaves the database unchanged; ${APP_NAME} asks again the next time it starts.`
        : ''),
  };
}

export function upgradeAnswer(name: string, copyPath: string): { message: string; detail: string } {
  return {
    message: `${name} was upgraded for this version of ${APP_NAME}.`,
    detail:
      `Older versions can't open it any more. A copy of the database as it was is kept next to ` +
      `it, until the next upgrade:\n\n${copyPath}`,
  };
}
