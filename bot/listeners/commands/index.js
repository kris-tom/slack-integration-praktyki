import { createFileUserMap } from '../../lib/user-map.js';
import { findUser } from './find.js';
import { listGetApi } from './list.js';
import { statusCommand } from './status.js';

export const register = (app) => {
  app.command('/list', listGetApi);

  // /find gets the persistent Slack <-> Deskly connection map so it can link
  // names to users even without the users:read scope.
  app.command('/find', (args) => findUser({ ...args, userMap: createFileUserMap() }));

  app.command('/status-change', statusCommand);
};
