export function environmentValue(env, name) {
  return env[environmentName(env, name)];
}

export function environmentName(env, name) {
  return env.APP_ENV === "development" ? `DEV_${name}` : name;
}
