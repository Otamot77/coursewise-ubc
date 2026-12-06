export const INITIAL_ROUTES = Object.freeze({ '/': 'home', '/my-classes': 'classes', '/explore': 'explore', '/course': 'course', '/gpa': 'gpa', '/data': 'data' });

/** Mark the correct page active in the HTML response, before the browser loads JS.
 * All other pages receive the native hidden attribute, preventing a flash of Home.
 * The client router still keeps navigation states up-to-date after initialization.
 */
export function renderInitialPage(html, pathname) {
  const active = INITIAL_ROUTES[pathname] ?? 'home';
  return html.replace(/<body(?=[\s>])/,'<body data-active-page="'+active+'"').replace(/<section\b[^>]*\bdata-page="([^"]+)"[^>]*>/g, (tag, pageName) => {
    if (!Object.values(INITIAL_ROUTES).includes(pageName)) return tag;
    const reset = tag
      .replace(/\s+hidden(?=\s|>)/g, '')
      .replace(/\bclass="([^"]*)"/, (_, cls) => {
        const classes = cls.split(/\s+/).filter(c => c && c !== 'is-active');
        if (pageName === active) classes.push('is-active');
        return `class="${classes.join(' ')}"`;
      });
    return pageName === active ? reset : reset.replace(/>$/, ' hidden>');
  });
}

