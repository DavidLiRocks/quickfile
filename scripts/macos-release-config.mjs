const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

// Tauri layers its platform config using JSON Merge Patch (RFC 7396).
function mergePatch(base, patch) {
  if (!isObject(patch)) return patch;
  const fields = new Map(isObject(base) ? Object.entries(base) : []);
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) fields.delete(key);
    else fields.set(key, mergePatch(fields.get(key), value));
  }
  return Object.fromEntries(fields);
}

export function macosReleaseConfig(base, overlay) {
  const config = mergePatch(base, overlay);
  if (config?.identifier !== 'dev.quickfile.reader' || config.app?.withGlobalTauri
      || config.app?.['with-global-tauri']
      || /native-test|wdio-webdriver/.test(JSON.stringify(config))) {
    throw new Error('Production configuration required.');
  }
  return config;
}
