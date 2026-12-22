/**
 * A person disconnects an assistant (#695, RN-AGT-089, RN-AUD-021): the
 * connection is listed for them, gone once they disconnect it, and from then
 * on its token reaches nothing, reads included, its renewal hands out nothing,
 * and the Audit page says what happened.
 *
 * The case connects an assistant of its own, so the connection every other
 * MCP case uses stays connected.
 */

import { expect, test } from '@playwright/test';
import type { ConnectionListDto, TimelinePageDto } from '@memorysmithapp/contracts';
import { apiToken } from '../support/accounts.js';
import { Api } from '../support/api.js';
import { FUNCTIONAL_CLIENT } from '../support/connector-client.js';
import { connectThroughBrowser } from '../support/connector-flow.js';
import { callRaw, connectAgent } from '../support/mcp.js';
import { readState } from '../support/state.js';

test('[route:GET /access/connections] [route:DELETE /access/connections/:id] a person disconnects an assistant, which reaches nothing after, and the Audit page says so (#695)', async ({
  page,
}) => {
  const state = readState();
  const person = new Api(state.surfaces.api, await apiToken(state, state.accounts.owner));
  const before = new Set(
    (await person.ok<ConnectionListDto>('GET', '/access/connections')).connections.map(
      (each) => each.connectionId,
    ),
  );

  const connector = await connectThroughBrowser({
    page,
    environment: state.environment,
    region: state.region,
    site: state.surfaces.site,
    mcp: state.surfaces.mcp,
    account: state.accounts.owner,
  });
  const agent = person.as(connector.accessToken);
  expect((await agent.call('GET', '/knowledge/notebooks')).status).toBe(200);

  const listed = (await person.ok<ConnectionListDto>('GET', '/access/connections')).connections;
  const connection = listed.find((each) => !before.has(each.connectionId));
  expect(connection, 'the new connection is listed for the person').toBeDefined();
  expect(connection?.clientName).toBe(FUNCTIONAL_CLIENT.name);
  // Its client is no assistant MemorySmith knows, so the connection keeps the
  // addresses the person typed the word for (#708, RN-AGT-090).
  expect(connection?.unexpectedAddresses).toEqual({
    publishedAt: new URL(connector.clientId).host,
    sentTo: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+$/),
  });
  const id = connection?.connectionId ?? '';

  // An assistant never disconnects anything; the person does.
  expect((await agent.call('DELETE', `/access/connections/${id}`)).status).not.toBe(204);
  expect((await person.call('DELETE', `/access/connections/${id}`)).status).toBe(204);

  const read = await agent.call<{ code: string }>('GET', '/knowledge/notebooks');
  expect(read.status).toBe(401);
  expect(read.body.code).toBe('CONNECTION_REVOKED');
  // Through the connector, the assistant is told the person disconnected it.
  const client = await connectAgent(state.surfaces.mcp, connector.accessToken);
  try {
    const answer = await callRaw(client, 'list_notebooks');
    expect(answer.isError).toBe(true);
    expect(answer.text).toContain('disconnected');
  } finally {
    await client.close();
  }

  // Its renewal hands out nothing.
  expect(connector.refreshToken).not.toBeNull();
  const renewed = await fetch(`${state.surfaces.mcp}/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: connector.refreshToken ?? '',
      client_id: connector.clientId,
    }).toString(),
  });
  expect(renewed.status).toBe(400);
  expect(((await renewed.json()) as { error: string }).error).toBe('invalid_grant');

  expect(
    (await person.ok<ConnectionListDto>('GET', '/access/connections')).connections.map(
      (each) => each.connectionId,
    ),
  ).not.toContain(id);

  // Read from where the connection is kept, at once: no projection runs.
  const timeline = await person.ok<TimelinePageDto>(
    'GET',
    `/audit/timeline?${new URLSearchParams([
      ['from', new Date(Date.now() - 3_600_000).toISOString()],
      ['kind', 'ConnectorDisconnected'],
      ['kind', 'ConnectorRefused'],
    ]).toString()}`,
  );
  const lines = timeline.lines.filter((line) => line.subjectId === id);
  expect(lines.map((line) => line.kind)).toEqual(
    expect.arrayContaining(['ConnectorDisconnected', 'ConnectorRefused']),
  );
  expect(lines.every((line) => line.notebookId === '')).toBe(true);
});
