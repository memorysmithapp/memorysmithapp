/**
 * Runtime configuration for the svc-agent Lambda.
 * Every value is injected by the CDK stack; nothing is hardcoded here.
 */
export interface AgentConfig {
  /** Public origin of this service, e.g. https://mcp.memorysmith.app */
  publicOrigin: string;
  /**
   * Origin of the site of the same environment, e.g. https://memorysmith.app,
   * which serves the icons the handshake declares and is its website.
   */
  siteOrigin: string;
  /** Cognito user pool issuer, e.g. https://cognito-idp.us-east-1.amazonaws.com/us-east-1_XXXX */
  cognitoIssuer: string;
  /** Cognito hosted-UI domain origin, e.g. https://memorysmith-auth.auth.us-east-1.amazoncognito.com */
  cognitoDomain: string;
  /** The single pre-registered Cognito app client used by the CIMD proxy. */
  proxyClientId: string;
  /**
   * Identifier of the Secrets Manager secret holding the HMAC key that signs
   * the state correlating the two OAuth legs. The value itself never travels
   * in the environment; it is read at runtime through a SecretResolver.
   */
  stateSecretId: string;
  /**
   * The organization's provider a sign-in goes straight to, sent as
   * `identity_provider`, when the installation signs in only through it
   * (#395). Absent, the sign-in page of the pool opens as it always did.
   */
  identityProvider?: string;
  /**
   * Whether this installation keeps a community catalog: off, the connector
   * serves none of its tools. Its delivery writes `COMMUNITY=off`; absent, it
   * is on, as it was before an installation could choose.
   */
  community?: boolean;
}

/** Whether the environment of this function keeps a community catalog. */
export function communityOf(env: NodeJS.ProcessEnv): boolean {
  return env['COMMUNITY'] !== 'off';
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AgentConfig {
  const required = (name: string): string => {
    const value = env[name];
    if (!value) throw new Error(`Missing required environment variable: ${name}`);
    return value;
  };
  return {
    publicOrigin: required('PUBLIC_ORIGIN').replace(/\/$/, ''),
    siteOrigin: required('SITE_ORIGIN').replace(/\/$/, ''),
    cognitoIssuer: required('COGNITO_ISSUER').replace(/\/$/, ''),
    cognitoDomain: required('COGNITO_DOMAIN').replace(/\/$/, ''),
    proxyClientId: required('PROXY_CLIENT_ID'),
    stateSecretId: required('STATE_SECRET_ID'),
    ...(env['IDENTITY_PROVIDER'] ? { identityProvider: env['IDENTITY_PROVIDER'] } : {}),
    community: communityOf(env),
  };
}
