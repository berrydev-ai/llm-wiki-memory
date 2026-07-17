const REDACTED = '[REDACTED]';

const PRIVATE_KEY_BLOCK =
  /(-----BEGIN ((?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?)-----)(?:[\s\S]*?(-----END \2-----)|[\s\S]*$)/g;

const IDENTIFIER = String.raw`[A-Za-z][A-Za-z0-9_-]*`;
const QUOTED_CREDENTIAL_ASSIGNMENT = new RegExp(
  String.raw`(["']?\b(${IDENTIFIER})\b["']?\s*[:=]\s*)(["'])([^\r\n]+?)\3`,
  'gm',
);
const UNTERMINATED_QUOTED_CREDENTIAL_ASSIGNMENT = new RegExp(
  String.raw`(["']?\b(${IDENTIFIER})\b["']?\s*[:=]\s*)(["'])(?![^\r\n]*\3)([\s\S]*)$`,
  'g',
);
const UNQUOTED_CREDENTIAL_ASSIGNMENT = new RegExp(
  String.raw`(["']?\b(${IDENTIFIER})\b["']?\s*[:=]\s*)(?![ \t]*["'])([^\r\n]+)`,
  'gm',
);
const QUOTED_WHITESPACE_ASSIGNMENT = new RegExp(
  String.raw`^([ \t]*)(${IDENTIFIER})([ \t]+)(["'])([^\r\n]+?)\4([ \t]*)$`,
  'gm',
);
const UNQUOTED_WHITESPACE_ASSIGNMENT = new RegExp(
  String.raw`^([ \t]*)(${IDENTIFIER})([ \t]+)([^\s]+)([ \t]*)$`,
  'gm',
);

const HOSTED_SERVICE_TOKENS = [
  /\b(?:github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{20,})\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bsk-(?:[A-Za-z0-9]+-)*[A-Za-z0-9_-]{20,}\b/g,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
  /\bAIza[A-Za-z0-9_-]{30,}\b/g,
  /\b(?:npm_|hf_)[A-Za-z0-9]{20,}\b/g,
  /\bglpat-[A-Za-z0-9_-]{20,}\b/g,
  /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g,
];
const KEY_QUALIFIERS = new Set([
  'access',
  'anthropic',
  'api',
  'auth',
  'aws',
  'azure',
  'client',
  'cloudflare',
  'encryption',
  'gcp',
  'github',
  'gitlab',
  'google',
  'jwt',
  'npm',
  'oauth',
  'openai',
  'pgp',
  'private',
  'service',
  'session',
  'signing',
  'slack',
  'ssh',
  'stripe',
  'webhook',
]);
const BEARER_PROSE_WORDS = new Set([
  'authentication',
  'authorization',
  'credential',
  'credentials',
  'header',
  'headers',
  'scheme',
  'token',
  'tokens',
]);

function redactPrivateKeyBlocks(text) {
  return text.replace(
    PRIVATE_KEY_BLOCK,
    (_, beginMarker, _keyType, endMarker) =>
      endMarker
        ? `${beginMarker}\n${REDACTED}\n${endMarker}`
        : `${beginMarker}\n${REDACTED}`,
  );
}

function identifierWords(name) {
  return name
    .replace(/([a-z\d])([A-Z])/g, '$1_$2')
    .split(/[_-]/)
    .map((word) => word.toLowerCase());
}

function hasTokenLikeValue(value) {
  const candidate = value
    .trim()
    .replace(/^["']|["']$/g, '')
    .split(/\s+/, 1)[0];
  if (candidate.length < 20) return false;

  const characterClasses = [
    /[a-z]/.test(candidate),
    /[A-Z]/.test(candidate),
    /\d/.test(candidate),
    /[^A-Za-z\d]/.test(candidate),
  ].filter(Boolean).length;

  return characterClasses >= 2 && new Set(candidate).size >= 10;
}

function isCredentialAssignment(name, value) {
  const words = identifierWords(name);

  if (
    words.some((word) =>
      /^(?:token|secret|password|credentials?|passwd|pwd)$/.test(word),
    )
  ) {
    return true;
  }

  const compactName = name.toLowerCase().replace(/[_-]/g, '');
  const hasQualifiedCompactKey = [...KEY_QUALIFIERS].some((qualifier) =>
    compactName.includes(`${qualifier}key`),
  );
  const hasKeyTerm = words.includes('key') || hasQualifiedCompactKey;
  if (!hasKeyTerm) return false;

  return (
    words.some((word) => KEY_QUALIFIERS.has(word)) ||
    hasQualifiedCompactKey ||
    hasTokenLikeValue(value)
  );
}

function redactBareBearer(match, label, value) {
  return BEARER_PROSE_WORDS.has(value.toLowerCase()) ||
    !hasTokenLikeValue(value)
    ? match
    : `${label}${REDACTED}`;
}

function redactUnquotedAssignment(match, label, name, value) {
  const commentMatch = value.match(/^([\s\S]*?)([ \t]+#[^\r\n]*)$/);
  const secretValue = commentMatch ? commentMatch[1] : value;
  const comment = commentMatch ? commentMatch[2] : '';
  return isCredentialAssignment(name, secretValue)
    ? `${label}${REDACTED}${comment}`
    : match;
}

function redactLineSecrets(text) {
  let redacted = text.replace(
    /(\b(?:Proxy-)?Authorization\s*:\s*Bearer\s+)([A-Za-z0-9._~+/-]+=*)/gi,
    `$1${REDACTED}`,
  );
  redacted = redacted.replace(
    /(\bBearer\s+)([A-Za-z0-9._~+/-]+=*)/gi,
    redactBareBearer,
  );

  redacted = redacted.replace(
    QUOTED_CREDENTIAL_ASSIGNMENT,
    (match, label, name, quote, value) =>
      isCredentialAssignment(name, value)
        ? `${label}${quote}${REDACTED}${quote}`
        : match,
  );
  redacted = redacted.replace(
    UNTERMINATED_QUOTED_CREDENTIAL_ASSIGNMENT,
    (match, label, name, quote, value) =>
      isCredentialAssignment(name, value)
        ? `${label}${quote}${REDACTED}`
        : match,
  );
  redacted = redacted.replace(
    UNQUOTED_CREDENTIAL_ASSIGNMENT,
    redactUnquotedAssignment,
  );

  // Whitespace assignment syntax is ambiguous, so require a whole name-value line.
  redacted = redacted.replace(
    QUOTED_WHITESPACE_ASSIGNMENT,
    (match, indentation, name, separator, quote, value, trailing) =>
      isCredentialAssignment(name, value)
        ? `${indentation}${name}${separator}${quote}${REDACTED}${quote}${trailing}`
        : match,
  );
  redacted = redacted.replace(
    UNQUOTED_WHITESPACE_ASSIGNMENT,
    (match, indentation, name, separator, value, trailing) =>
      isCredentialAssignment(name, value)
        ? `${indentation}${name}${separator}${REDACTED}${trailing}`
        : match,
  );
  redacted = redacted.replace(
    /(\b[a-z][a-z\d+.-]*:\/\/[^/\s:@]*:)([^@\s/]+)(@)/gi,
    `$1${REDACTED}$3`,
  );

  for (const pattern of HOSTED_SERVICE_TOKENS) {
    redacted = redacted.replace(pattern, REDACTED);
  }

  return redacted;
}

/**
 * Replace common secret forms with a stable marker while preserving labels.
 *
 * @param {string} text Text that may contain secrets.
 * @returns {string} Text with recognized secret values removed.
 */
export function redactSecrets(text) {
  return redactLineSecrets(redactPrivateKeyBlocks(text));
}
