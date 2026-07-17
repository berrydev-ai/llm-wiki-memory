import assert from 'node:assert/strict';
import test from 'node:test';

import { redactSecrets } from '../src/redaction.mjs';

test('redactSecrets preserves bearer labels and removes their values', () => {
  assert.equal(
    redactSecrets('Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.signature'),
    'Authorization: Bearer [REDACTED]',
  );
});

test('redactSecrets removes bare bearer values outside authorization headers', () => {
  assert.equal(
    redactSecrets('Token exchange: Bearer opaque-value-1234567890abcdef'),
    'Token exchange: Bearer [REDACTED]',
  );
});

test('redactSecrets replaces private-key bodies while preserving their markers', () => {
  const privateKey = [
    '-----BEGIN RSA PRIVATE KEY-----',
    'MIIEowIBAAKCAQEAtestkeymaterial',
    'more-private-key-material',
    '-----END RSA PRIVATE KEY-----',
  ].join('\n');

  assert.equal(
    redactSecrets(privateKey),
    [
      '-----BEGIN RSA PRIVATE KEY-----',
      '[REDACTED]',
      '-----END RSA PRIVATE KEY-----',
    ].join('\n'),
  );
});

test('redactSecrets removes a truncated private-key block through end-of-input', () => {
  const privateKey = [
    'Before the key',
    '-----BEGIN OPENSSH PRIVATE KEY-----',
    'truncated-private-key-material',
    'more-private-key-material',
  ].join('\n');

  assert.equal(
    redactSecrets(privateKey),
    [
      'Before the key',
      '-----BEGIN OPENSSH PRIVATE KEY-----',
      '[REDACTED]',
    ].join('\n'),
  );
});

test('redactSecrets removes quoted and unquoted credential assignments', () => {
  const input = [
    'OPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuvwxyz',
    'password: "correct horse battery staple"',
    "client-secret = 'abcdefghijklmnop'",
  ].join('\n');

  assert.equal(
    redactSecrets(input),
    [
      'OPENAI_API_KEY=[REDACTED]',
      'password: "[REDACTED]"',
      "client-secret = '[REDACTED]'",
    ].join('\n'),
  );
});

test('redactSecrets removes the full remainder of multi-word assignments', () => {
  const input = [
    'password=correct horse battery staple',
    'CLIENT_SECRET: red blue green',
  ].join('\n');

  assert.equal(
    redactSecrets(input),
    ['password=[REDACTED]', 'CLIENT_SECRET: [REDACTED]'].join('\n'),
  );
});

test('redactSecrets removes unterminated quoted credential values through end-of-input', () => {
  assert.equal(
    redactSecrets('password="correct horse battery staple'),
    'password="[REDACTED]',
  );
});

test('redactSecrets preserves assignment comments and ordinary public identifiers', () => {
  const input = [
    'password: secret # used by service',
    'public_key=customer_id',
  ].join('\n');

  assert.equal(
    redactSecrets(input),
    ['password: [REDACTED] # used by service', 'public_key=customer_id'].join(
      '\n',
    ),
  );
});

test('redactSecrets handles prefixed credential names without changing prose', () => {
  const input = [
    'AWS_SECRET_ACCESS_KEY=equals-value-123',
    'AWS_SECRET_ACCESS_KEY: colon-value-456',
    'AWS_SECRET_ACCESS_KEY whitespace-value-789',
    'The AWS_SECRET_ACCESS_KEY name identifies an AWS credential.',
  ].join('\n');

  assert.equal(
    redactSecrets(input),
    [
      'AWS_SECRET_ACCESS_KEY=[REDACTED]',
      'AWS_SECRET_ACCESS_KEY: [REDACTED]',
      'AWS_SECRET_ACCESS_KEY [REDACTED]',
      'The AWS_SECRET_ACCESS_KEY name identifies an AWS credential.',
    ].join('\n'),
  );
});

test('redactSecrets leaves ordinary key assignments unchanged', () => {
  const text = ['cache_key=users', 'database_key=customer_id'].join('\n');

  assert.equal(redactSecrets(text), text);
});

test('redactSecrets removes hosted-service token shapes', () => {
  const githubToken = ['gh', 'p_', 'abcdefghijklmnopqrstuvwxyz1234567890'].join('');
  const slackToken = [
    'xox',
    'b-',
    '123456789012-123456789012-abcdefghijklmnop',
  ].join('');
  const openAiToken = ['sk', '-proj-', 'abcdefghijklmnopqrstuvwxyz123456'].join('');
  const input = [
    `GitHub ${githubToken}`,
    `Slack ${slackToken}`,
    `OpenAI ${openAiToken}`,
  ].join('\n');

  assert.equal(
    redactSecrets(input),
    ['GitHub [REDACTED]', 'Slack [REDACTED]', 'OpenAI [REDACTED]'].join(
      '\n',
    ),
  );
});

test('redactSecrets removes URL passwords while preserving the rest of the URL', () => {
  assert.equal(
    redactSecrets('Connect to postgresql://wiki-user:p%40ssword@db.example.test/wiki'),
    'Connect to postgresql://wiki-user:[REDACTED]@db.example.test/wiki',
  );
});

test('redactSecrets leaves ordinary technical text unchanged', () => {
  const text = [
    'Bearer authentication is configured by the API client.',
    'Bearer support is enabled',
    'Set the password field through the credential provider.',
    'The sketched token flow uses Authorization headers.',
  ].join('\n');

  assert.equal(redactSecrets(text), text);
});
