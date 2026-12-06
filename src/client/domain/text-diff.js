function isHighSurrogate(code) {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code) {
  return code >= 0xdc00 && code <= 0xdfff;
}

/**
 * Smallest single replacement that turns `before` into `after`, or null when equal.
 * Boundaries never split a UTF-16 surrogate pair.
 */
export function computeTextChange(before = '', after = '') {
  if (before === after) {
    return null;
  }

  const maxPrefix = Math.min(before.length, after.length);
  let prefix = 0;
  while (prefix < maxPrefix && before.charCodeAt(prefix) === after.charCodeAt(prefix)) {
    prefix += 1;
  }
  if (prefix > 0 && isHighSurrogate(before.charCodeAt(prefix - 1))) {
    prefix -= 1;
  }

  const maxSuffix = Math.min(before.length, after.length) - prefix;
  let suffix = 0;
  while (
    suffix < maxSuffix
    && before.charCodeAt(before.length - 1 - suffix) === after.charCodeAt(after.length - 1 - suffix)
  ) {
    suffix += 1;
  }
  if (suffix > 0 && isLowSurrogate(before.charCodeAt(before.length - suffix))) {
    suffix -= 1;
  }

  return {
    from: prefix,
    insert: after.slice(prefix, after.length - suffix),
    to: before.length - suffix,
  };
}

export function applyTextChange(text = '', change = null) {
  if (!change) {
    return text;
  }
  return text.slice(0, change.from) + change.insert + text.slice(change.to);
}
