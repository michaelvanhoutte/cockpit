import { registeredConnectorListSchema, type RegisteredConnectorList } from '@cockpit/shared';
import { api, refusal } from './api/client';
import type { ConnectAnswer } from './components/ConnectionChoice';

/**
 * Starting a connection from Settings' Connections (`components/ManageConnections.tsx`): the connectors the registry
 * holds and the address a connect leaves by.
 */

/** The connectors the registry holds, which the Add-a-connection cards are drawn from (issue 894). */
export async function fetchRegisteredConnectors(): Promise<RegisteredConnectorList> {
  const res = await api.v1.connectors.$get();
  if (!res.ok) throw refusal('connectors', res.status);
  return registeredConnectorListSchema.parse(await res.json());
}

/**
 * Connecting a registered source is a navigation, not a request: the browser
 * leaves for Microsoft and comes back to a page, so there is nothing here to
 * await and nothing to parse - the same shape `SIGN_IN_PATH` (`api/client.ts`)
 * has, and the same reason.
 *
 * It comes back to `/w/<workspaceId>?connections=connected|refused`, which is
 * what reopens Settings over the Workspace it was started from.
 */
export function connectPath(workspaceId: string, connectorId: string, answer: ConnectAnswer = {}): string {
  const path = `/v1/workspaces/${encodeURIComponent(workspaceId)}/connections/${encodeURIComponent(connectorId)}/connect`;
  // The answers to the connector's one question and to whether it files by
  // name, which the Worker carries through the source in the attempt it keeps
  // (issues 942, 1147).
  const asked = new URLSearchParams();
  if (answer.choice !== undefined) asked.set('choice', answer.choice);
  if (answer.filesByName !== undefined) asked.set('filesByName', String(answer.filesByName));
  // And how many days after it arrives each Item is due, `none` for none (issue 1409).
  if (answer.dueInDays !== undefined) asked.set('dueInDays', answer.dueInDays === null ? 'none' : String(answer.dueInDays));
  // And your Cockpit alias, `none` for none (issue 1760).
  if (answer.ownAlias !== undefined) asked.set('ownAlias', answer.ownAlias ?? 'none');
  const query = asked.toString();
  return query ? `${path}?${query}` : path;
}

/** Leaves the application for the source, as every Connect does: a whole-page navigation, not a popup nothing else in this app uses. */
export const leaveFor = (path: string): void => window.location.assign(path);
