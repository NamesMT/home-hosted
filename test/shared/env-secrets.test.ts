import { describe, expect, it } from 'vitest'
import { envSecretWarning, moveEnvToSecret, secretLookingEnv } from '#src/shared/env-secrets'

const flagged = (name: string, ...value: [unknown?]): boolean => secretLookingEnv({ [name]: value.length === 0 ? 'x9' : value[0] }).length === 1

describe('secretLookingEnv', () => {
  it.each(['BOT_TOKEN', 'TOKEN', 'DB_PASSWORD', 'SMTP_PASS', 'JWT_SECRET', 'OPENAI_API_KEY', 'APIKEY', 'SSH_PRIVATE_KEY', 'AWS_SECRET_ACCESS_KEY', 'db_password', 'DB_PWD', 'PGPASSWORD', 'SECRET_KEY_BASE'])('flags %s', (name) => {
    expect(flagged(name)).toBe(true)
  })

  it.each(['OAUTH_TOKEN_URL', 'DB_PASSWORD_FILE', 'MAX_TOKENS', 'PUBLIC_KEY', 'NEXT_PUBLIC_API_KEY', 'AWS_ACCESS_KEY_ID', 'TOKENIZER', 'NONSECRET', 'BYPASS', 'KEY', 'SORT_KEY', 'PWD', 'OLDPWD'])('leaves %s alone', (name) => {
    expect(flagged(name)).toBe(false)
  })

  it('leaves a value that holds no secret alone', () => {
    const reference = ['$', '{DB_PASSWORD}'].join('')
    for (const value of ['', ' ', 'true', '0', '/run/secrets/db', reference, null, undefined])
      expect(flagged('DB_PASSWORD', value), String(value)).toBe(false)
    expect(flagged('DB_PASSWORD', `${reference}hunter2`)).toBe(true)
  })

  it('names every variable and points to secretEnv', () => {
    expect(envSecretWarning(['A_TOKEN'])).toMatch(/^A_TOKEN looks like a secret.*secretEnv/)
    expect(envSecretWarning(['A_TOKEN', 'B_SECRET'])).toMatch(/^A_TOKEN, B_SECRET look like secrets/)
  })
})

describe('moveEnvToSecret', () => {
  it('takes the line out, declares the name once and hands the value back', () => {
    expect(moveEnvToSecret({ env: 'PORT=1\n API_TOKEN = a=b \nMODE=x', secretEnv: 'OTHER\n' }, 'API_TOKEN'))
      .toEqual({ env: 'PORT=1\nMODE=x', secretEnv: 'OTHER\nAPI_TOKEN', value: 'a=b' })
    expect(moveEnvToSecret({ env: 'API_TOKEN=old\nAPI_TOKEN=new', secretEnv: 'API_TOKEN' }, 'API_TOKEN'))
      .toEqual({ env: '', secretEnv: 'API_TOKEN', value: 'new' })
  })
})
