/**
 * What may be destroyed, and by whom. Both answers are one line of a template
 * and neither is checked by a compiler, for the same reason nothing compared
 * the environment of a handler to its stack: the work is backend source and the
 * policy is a CDK property. This reads the template and names the principal.
 *
 * **The upload of an import** is discarded once the import ends, whichever way
 * it ended (RN-PRT-014). That permission was written for the API, because the
 * import used to run there; when the work moved into the transfer worker the
 * permission stayed behind, and the delete it could not do REPLACED the verdict
 * of the import: a notebook was written whole and the job said it failed (#148).
 *
 * **An entry of the trail** may be removed by exactly one principal, the purge,
 * and only as part of a deletion (INV-06, RN-AUD-011). A guarantee of that
 * shape is worth exactly as much as the number of principals that hold it.
 */

import { Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { environmentOf, stackId, type EnvironmentConfig } from '../config/environments.js';
import { DataStack } from '../stacks/data.stack.js';
import { IdentityStack } from '../stacks/identity.stack.js';
import { NetworkStack } from '../stacks/network.stack.js';
import { ApiStack } from '../stacks/api.stack.js';
import { ProjectionsStack } from '../stacks/projections.stack.js';
import { SOCIAL_CLIENTS, testApp } from './stacks.js';

const ENVIRONMENTS = {
  staging: {
    account: '222222222222',
    region: 'us-east-1',
    hostedZoneName: 'stg.memorysmith.app',
    hostedZoneId: 'ZSTAGING',
    socialProviders: SOCIAL_CLIENTS,
    delegations: [],
  },
};

/** Where an import leaves the file it was given, under any subscription. */
const UPLOADS = 's/*/imports/*';

const TRANSFER_WORKER = 'Builds the archive of an export, and records how far it got.';

function templates(): { api: Template; projections: Template } {
  // No bundling: this case reads a template, and a Lambda bundle is not one.
  const app = testApp({
    context: { environment: 'staging', environments: ENVIRONMENTS, 'aws:cdk:bundling-stacks': [] },
  });
  const environment: EnvironmentConfig = environmentOf(app.node);
  const env = { account: environment.account, region: environment.region };

  const network = new NetworkStack(app, stackId(environment, 'Network'), { env, environment });
  const data = new DataStack(app, stackId(environment, 'Data'), {
    env,
    environment,
    siteOrigin: `https://${network.siteDomainName}`,
  });
  const identity = new IdentityStack(app, stackId(environment, 'Identity'), {
    env,
    environment,
    accessTable: data.accessTable.table,
    mcpOrigin: `https://${network.mcpDomainName}`,
    siteDomainName: network.siteDomainName,
    authDomainName: network.authDomainName,
    authCertificate: network.authCertificate,
    hostedZone: network.hostedZone,
    senderAddress: network.senderAddress,
  });
  const api = new ApiStack(app, stackId(environment, 'Api'), {
    env,
    environment,
    data,
    hostedZone: network.hostedZone,
    certificate: network.apiCertificate,
    apiDomainName: network.apiDomainName,
    uploadsDomainName: network.uploadsDomainName,
    uploadsCertificate: network.uploadsCertificate,
    filesDomainName: network.filesDomainName,
    filesCertificate: network.filesCertificate,
    userPool: identity.userPool,
    cognitoIssuer: identity.issuer,
    connectorClientId: identity.proxyClient.userPoolClientId,
    webClientId: identity.webClient.userPoolClientId,
    frontendOrigin: `https://${network.siteDomainName}`,
  });
  const projections = new ProjectionsStack(app, stackId(environment, 'Projections'), {
    env,
    environment,
    data,
  });
  return { api: Template.fromStack(api), projections: Template.fromStack(projections) };
}

/** The role of every function of the stack, keyed by the description it declares. */
function rolesByDescription(template: Template): Map<string, string> {
  const found = new Map<string, string>();
  for (const resource of Object.values(template.findResources('AWS::Lambda::Function'))) {
    const properties = resource.Properties as {
      Description?: string;
      Role?: { 'Fn::GetAtt'?: string[] };
    };
    const role = properties.Role?.['Fn::GetAtt']?.[0];
    if (properties.Description && role) found.set(properties.Description, role);
  }
  return found;
}

interface Allowed {
  readonly actions: string[];
  /** The resource as the template writes it: an import, a join, a literal. */
  readonly resource: string;
}

/** Everything one role is allowed to do, statement by statement. */
function allowedOf(template: Template, role: string): Allowed[] {
  const found: Allowed[] = [];
  for (const policy of Object.values(template.findResources('AWS::IAM::Policy'))) {
    const properties = policy.Properties as {
      Roles?: Array<{ Ref?: string }>;
      PolicyDocument?: { Statement?: unknown[] };
    };
    if (!(properties.Roles ?? []).some((each) => each.Ref === role)) continue;
    for (const statement of properties.PolicyDocument?.Statement ?? []) {
      const each = statement as { Effect?: string; Action?: string | string[]; Resource?: unknown };
      if (each.Effect !== 'Allow') continue;
      found.push({
        actions: typeof each.Action === 'string' ? [each.Action] : (each.Action ?? []),
        resource: JSON.stringify(each.Resource ?? ''),
      });
    }
  }
  return found;
}

/** Everything one role is explicitly denied, which no Allow can override. */
function deniedOf(template: Template, role: string): string[] {
  const found: string[] = [];
  for (const policy of Object.values(template.findResources('AWS::IAM::Policy'))) {
    const properties = policy.Properties as {
      Roles?: Array<{ Ref?: string }>;
      PolicyDocument?: { Statement?: unknown[] };
    };
    if (!(properties.Roles ?? []).some((each) => each.Ref === role)) continue;
    for (const statement of properties.PolicyDocument?.Statement ?? []) {
      const each = statement as { Effect?: string; Action?: string | string[] };
      if (each.Effect !== 'Deny') continue;
      found.push(...(typeof each.Action === 'string' ? [each.Action] : (each.Action ?? [])));
    }
  }
  return found;
}

const deletesUnderUploads = (allowed: Allowed[]): Allowed[] =>
  allowed.filter(
    (each) =>
      each.resource.includes(UPLOADS) &&
      each.actions.some((action) => action.startsWith('s3:Delete')),
  );

const SYNTHESISED = templates();

describe('the upload an import discards', () => {
  const template = SYNTHESISED.api;
  const roles = rolesByDescription(template);

  it('is deletable by the worker that runs the import', () => {
    const role = roles.get(TRANSFER_WORKER);
    expect(role, `no function is described as "${TRANSFER_WORKER}"`).toBeDefined();

    const statements = deletesUnderUploads(allowedOf(template, role ?? ''));
    expect(statements.flatMap((each) => each.actions)).toEqual(['s3:DeleteObject']);
  });

  it('is named by no other principal of the stack', () => {
    // The API presigns the upload and inspects it; it stopped discarding it
    // when the import moved into the worker.
    for (const [description, role] of roles) {
      if (description === TRANSFER_WORKER) continue;
      expect(
        deletesUnderUploads(allowedOf(template, role)),
        `${description} names the uploads of an import`,
      ).toEqual([]);
    }
  });

  it('is, with the parts of an upload it finishes, all the worker may delete, and never a revision of a note or a file', () => {
    // A delete of a VERSION of a note or a file destroys it, and exactly one
    // principal in this system may do that (INV-08, RN-KNW-047). The worker is
    // not it: its delete of an import leaves a marker the lifecycle rule of the
    // tag collects, and the parts of an upload it finishes (#480) are no file
    // yet, the delete the API holds for `uploads/` and for nothing else.
    const deletes = allowedOf(template, roles.get(TRANSFER_WORKER) ?? '').filter((each) =>
      each.actions.some((action) => action.startsWith('s3:Delete')),
    );
    const imports = deletes.filter((each) => each.resource.includes(UPLOADS));
    const parts = deletes.filter((each) => each.resource.includes('/uploads/'));
    expect(imports.flatMap((each) => each.actions)).toEqual(['s3:DeleteObject']);
    expect(parts.flatMap((each) => each.actions).sort()).toEqual([
      's3:DeleteObject',
      's3:DeleteObjectVersion',
    ]);
    expect(imports.length + parts.length).toBe(deletes.length);
  });
});

/**
 * Importing a kept export copies its archive to an upload key inside the
 * bucket (#207, RN-PRT-020). A CopyObject is two permissions at once: reading
 * the source, under `exports/`, and writing the destination with the tag an
 * upload wears, under `imports/`. Neither is a new grant — the API already
 * reads the bucket and puts into it — and this holds that, because a copy the
 * role cannot make fails only once somebody tries it on staging.
 */
describe('the copy of a kept export into an upload', () => {
  const API = 'MemorySmith core API: access, knowledge, discovery and audit reads.';
  const template = SYNTHESISED.api;
  const allowed = allowedOf(template, rolesByDescription(template).get(API) ?? '');
  /** Whether a statement reaches every object of the content bucket. */
  const onEveryObject = (each: Allowed): boolean =>
    each.resource.includes('ContentBucket') && each.resource.includes('/*');

  it('may read the archive of an export', () => {
    expect(
      allowed.some(
        (each) =>
          onEveryObject(each) &&
          each.actions.some((action) => action === 's3:GetObject' || action === 's3:GetObject*'),
      ),
    ).toBe(true);
  });

  it('may write the upload and tag it as one, so it expires like one (RN-PRT-014)', () => {
    const puts = allowed.filter(onEveryObject).flatMap((each) => each.actions);
    expect(puts).toContain('s3:PutObject');
    expect(
      allowed.some(
        (each) => each.resource.includes(UPLOADS) && each.actions.includes('s3:PutObjectTagging'),
      ),
    ).toBe(true);
  });

  it('never destroys what it copied from, beyond what deleting an export already does', () => {
    // The API deletes a version under `exports/` (RN-PRT-020), under
    // `models/` (a version a model kept before #431 is a kept export, #353)
    // and under `uploads/` (RN-PRT-028), and nowhere else: the copy adds no delete of
    // any kind, and no revision of a note or a file is within its reach.
    const deletes = allowed.filter((each) =>
      each.actions.some((action) => action.startsWith('s3:Delete')),
    );
    expect(
      deletes.every(
        (each) =>
          each.resource.includes('s/*/exports/*') ||
          each.resource.includes('s/*/models/*') ||
          each.resource.includes('s/*/uploads/*'),
      ),
    ).toBe(true);
    expect(deletes.some((each) => each.resource.includes('s/*/uploads/*'))).toBe(true);
  });
});

/**
 * Who may remove an entry of the trail (INV-06, RN-AUD-011).
 *
 * The trail stopped being "nothing is ever removed" and became "nothing is
 * ever altered, and exactly ONE principal removes — the purge, as part of a
 * deletion". A guarantee of that shape is worth exactly as much as the number
 * of principals that hold it, so this counts them.
 */
describe('removing an entry of the trail', () => {
  const PURGE = 'Destroys the content and the items a deletion invalidated.';
  const AUDIT_CONSUMER = 'Appends every event of the bus to the audit trail. Append-only by IAM.';
  const TRANSFER = TRANSFER_WORKER;

  /**
   * Whether a principal can actually remove one: by `DeleteItem`, or by the
   * delete a `BatchWriteItem` carries as readily as a put. An `Allow` of either
   * removes unless an explicit `Deny` of that same action stands, which no
   * `Allow` can override — the whole reason the trail is guaranteed by IAM
   * and not by a promise.
   */
  function canRemove(template: Template, role: string): boolean {
    const denied = deniedOf(template, role);
    return allowedOf(template, role).some(
      (each) =>
        each.resource.includes('AuditTable') &&
        each.actions.some(
          (action) =>
            (action === 'dynamodb:DeleteItem' || action === 'dynamodb:BatchWriteItem') &&
            !denied.includes(action),
        ),
    );
  }

  function removersOfTheTrail(): string[] {
    const found: string[] = [];
    for (const template of [SYNTHESISED.api, SYNTHESISED.projections]) {
      for (const [description, role] of rolesByDescription(template)) {
        if (canRemove(template, role)) found.push(description);
      }
    }
    return found;
  }

  it('is within reach of the purge worker, and of nothing else', () => {
    expect(removersOfTheTrail()).toEqual([PURGE]);
  });

  it('is denied to everything that writes the trail without destroying it', () => {
    // Both append, entry by entry: the consumer of every event of the bus, and
    // the worker that brings the history of an archive back (RN-PRT-023).
    // Neither holds the delete a batch carries.
    for (const [description, template] of [
      [AUDIT_CONSUMER, SYNTHESISED.projections],
      [TRANSFER, SYNTHESISED.api],
    ] as const) {
      const role = rolesByDescription(template).get(description);
      expect(role, `no function is described as "${description}"`).toBeDefined();
      expect(deniedOf(template, role ?? '')).toContain('dynamodb:DeleteItem');
      expect(deniedOf(template, role ?? '')).toContain('dynamodb:BatchWriteItem');
    }
  });

  it('never means altering one, for anybody', () => {
    for (const template of [SYNTHESISED.api, SYNTHESISED.projections]) {
      for (const [description, role] of rolesByDescription(template)) {
        const alters =
          allowedOf(template, role).some(
            (each) =>
              each.resource.includes('AuditTable') && each.actions.includes('dynamodb:UpdateItem'),
          ) && !deniedOf(template, role).includes('dynamodb:UpdateItem');
        expect(alters, `${description} may alter an entry of the trail`).toBe(false);
      }
    }
  });
});

/**
 * The renderer opens a page as the person who asked, and reads the note
 * through the API like them. Of the bucket it reads exactly one thing, the
 * draft a preview draws (#260, RN-PRT-032), and it writes only what it makes:
 * a PDF, an image, or why there is none.
 */
describe('the renderer of prints and previews', () => {
  const RENDERER =
    'Opens the print or the preview page of a note as the person who asked, and saves it as a PDF or a PNG.';

  it('reads only under previews, and writes only under prints and previews', () => {
    const template = SYNTHESISED.api;
    const role = rolesByDescription(template).get(RENDERER);
    expect(role, `no function is described as "${RENDERER}"`).toBeDefined();
    const s3 = allowedOf(template, role ?? '').filter((each) =>
      each.actions.some((action) => action.startsWith('s3:')),
    );
    const reads = s3.filter((each) => each.actions.some((action) => action.startsWith('s3:Get')));
    const puts = s3.filter((each) => each.actions.some((action) => action.startsWith('s3:Put')));
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.every((each) => each.resource.includes('s/*/previews/*'))).toBe(true);
    expect(
      puts
        .flatMap((each) => [...each.resource.matchAll(/s\/\*\/(\w+)\/\*/g)].map((m) => m[1]))
        .sort(),
    ).toEqual(['previews', 'prints']);
    expect(s3.some((each) => each.actions.some((action) => action.startsWith('s3:Delete')))).toBe(
      false,
    );
  });
});

/**
 * The public route of the community catalog answers anybody (#356, #360), so
 * what keeps it from reaching a subscription is its role: the catalog entries,
 * the status of a subscription and the snapshots of versions, read, and
 * nothing written.
 */
describe('the public route of the catalog', () => {
  const PUBLIC_CATALOG = 'MemorySmith community catalog: the public, read-only route.';
  const { api } = templates();
  const role = rolesByDescription(api).get(PUBLIC_CATALOG) ?? '';
  const allowed = allowedOf(api, role);

  it('is a function of its own', () => {
    expect(role).not.toBe('');
  });

  it('only reads', () => {
    const actions = allowed.flatMap((each) => each.actions);
    const reads = /^(dynamodb:(GetItem|Query)|s3:GetObject(Version)?|logs:|xray:)/;
    expect(actions.filter((action) => !reads.test(action))).toEqual([]);
  });

  it('reads the content of notes, Guidance and Templates, and no other object (#431)', () => {
    const s3 = allowed.filter((each) => each.actions.some((action) => action.startsWith('s3:')));
    expect(s3).toHaveLength(1);
    expect(s3[0]?.resource).toContain('s/*/c/*');
  });

  it('reads the catalog partition of the portability table, the status of a subscription, a notebook and its trail', () => {
    const statements = Object.values(api.findResources('AWS::IAM::Policy'))
      .filter((policy) =>
        ((policy.Properties as { Roles?: Array<{ Ref?: string }> }).Roles ?? []).some(
          (each) => each.Ref === role,
        ),
      )
      .flatMap(
        (policy) =>
          (policy.Properties as { PolicyDocument: { Statement: Array<Record<string, unknown>> } })
            .PolicyDocument.Statement,
      )
      .filter((statement) => JSON.stringify(statement['Action']).includes('dynamodb:'));
    expect(statements).toHaveLength(4);
    const conditioned = statements.filter((statement) => statement['Condition'] !== undefined);
    expect(conditioned).toHaveLength(2);
    expect(JSON.stringify(conditioned)).toContain('"dynamodb:LeadingKeys":["CATALOG"]');
    expect(JSON.stringify(conditioned)).toContain('"dynamodb:Attributes":["PK","SK","status"]');
    // The trail is read through its index only, and nothing of it is written (INV-06).
    const trail = statements.find((statement) =>
      JSON.stringify(statement['Resource']).includes('AuditTable'),
    );
    expect(trail?.['Action']).toBe('dynamodb:Query');
    expect(JSON.stringify(trail?.['Resource'])).toContain('/index/*');
  });
});

/**
 * The function that deletes the versions models kept before #431 (#434): what
 * a role of delivery invokes in place of reaching the data itself, so it must
 * reach the records of transfers and the archives of versions, and nothing of
 * a notebook, a note or the trail.
 */
describe('the deletion of the versions models kept before #431', () => {
  const FORGET = 'MemorySmith maintenance: deletes the versions models kept before #431.';
  const { api } = templates();
  const role = rolesByDescription(api).get(FORGET) ?? '';
  const allowed = allowedOf(api, role);

  it('is a function of its own', () => {
    expect(role).not.toBe('');
  });

  it('deletes objects under models/ and no other object', () => {
    const s3 = allowed.filter((each) => each.actions.some((action) => action.startsWith('s3:')));
    expect(s3).toHaveLength(1);
    expect(s3[0]?.actions.sort()).toEqual(['s3:DeleteObject', 's3:DeleteObjectVersion']);
    expect(s3[0]?.resource).toContain('s/*/models/*');
  });

  it('reaches the portability table and no other', () => {
    const tables = allowed.filter((each) =>
      each.actions.some((action) => action.startsWith('dynamodb:')),
    );
    expect(tables).toHaveLength(1);
    expect(tables[0]?.resource).toContain('PortabilityTable');
    expect(JSON.stringify(allowed)).not.toMatch(/KnowledgeTable|AuditTable|AccessTable/);
  });
});

/**
 * A tag is what the lifecycle rule of the content bucket expires every
 * version by (`lifecycle=export`, a day), so whoever may tag an object may
 * have it destroyed. No function that writes notes or files may tag one: the
 * API tags only the upload of an import and the draft of a preview, the
 * transfer worker only the copy of a model it writes as an upload (#729), and
 * the renderer only what it draws (INV-08).
 */
describe('tagging an object of the content bucket', () => {
  const API = 'MemorySmith core API: access, knowledge, discovery and audit reads.';
  const PRINTER =
    'Opens the print or the preview page of a note as the person who asked, and saves it as a PDF or a PNG.';
  const template = SYNTHESISED.api;
  const roles = rolesByDescription(template);
  const TAGGING = ['s3:PutObjectTagging', 's3:PutObjectVersionTagging'];
  const tags = (action: string): boolean =>
    TAGGING.includes(action) || action === 's3:PutObject*' || action === 's3:*';
  /** The object patterns of the bucket a statement names, `*` for all of them. */
  const patternsOf = (each: Allowed): string[] =>
    [...each.resource.matchAll(/ContentBucket[^/]*\/([^"]+)"/g)].map((match) => match[1] ?? '');

  it('names, for every function that puts, only the objects that expire by it', () => {
    for (const [description, expected] of [
      [API, ['s/*/imports/*', 's/*/previews/*']],
      [TRANSFER_WORKER, ['s/*/imports/*']],
      [PRINTER, ['s/*/previews/*', 's/*/prints/*']],
    ] as const) {
      const role = roles.get(description);
      expect(role, `no function is described as "${description}"`).toBeDefined();
      const tagging = allowedOf(template, role ?? '').filter((each) => each.actions.some(tags));
      const patterns = tagging.flatMap(patternsOf);
      expect(patterns.length, `${description} names a resource no pattern was read from`).toBe(
        tagging.length === 0 ? 0 : patterns.length,
      );
      expect(patterns).not.toContain('*');
      expect([...new Set(patterns)].sort()).toEqual([...expected]);
      // Never the tag of a version, which no write of either needs.
      expect(tagging.flatMap((each) => each.actions)).not.toContain('s3:PutObjectVersionTagging');
    }
  });

  it('still lets the API and the transfer worker put an object anywhere, untagged', () => {
    for (const description of [API, TRANSFER_WORKER]) {
      const puts = allowedOf(template, roles.get(description) ?? '').filter(
        (each) => each.actions.includes('s3:PutObject') && patternsOf(each).includes('*'),
      );
      expect(puts, `${description} cannot put an object`).not.toEqual([]);
      for (const each of puts) expect(each.actions.some(tags)).toBe(false);
    }
  });
});
