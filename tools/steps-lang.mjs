// 默认语言: 中国用户 (浏览器首选中文, 或时区在中国) 打开是中文; 其余英文; 访客自己选过的优先.
//   node tools/cdp.mjs dist/IceHaloImageStitching.html tools/steps-lang.mjs
let bad = 0;
const ok = (name, cond, info = '') => { if (!cond) bad++; console.log(`${cond ? 'ok ' : 'BAD'} ${name}${info ? '  ' + info : ''}`); };

export default async function (t) {
  const open = async (locale, tz, saved) => {
    await t.raw('Emulation.setLocaleOverride', { locale });
    await t.raw('Emulation.setTimezoneOverride', { timezoneId: tz });
    await t.raw('Network.enable', {});
    await t.raw('Network.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', acceptLanguage: locale });
    await t.ev(`localStorage.clear(); ${saved ? `localStorage.setItem('ice-halo-image-stitching.lang', '${saved}');` : ''} location.hash = '#fresh,notour'; location.reload(); 1`);
    await t.sleep(1500);
    return JSON.parse(await t.ev(`JSON.stringify({ lang: document.documentElement.lang, nav: navigator.language, tz: Intl.DateTimeFormat().resolvedOptions().timeZone, title: document.querySelector('.brand-text strong').textContent })`));
  };
  let r = await open('zh-CN', 'Asia/Shanghai'); ok('Chinese browser in China → Chinese', r.lang === 'zh-CN', JSON.stringify(r));
  r = await open('zh-CN', 'America/Vancouver'); ok('Chinese browser abroad → Chinese', r.lang === 'zh-CN', JSON.stringify(r));
  r = await open('en-US', 'Asia/Shanghai'); ok('English browser, China time zone → Chinese', r.lang === 'zh-CN', JSON.stringify(r));
  r = await open('en-US', 'America/Vancouver'); ok('English browser abroad → English', r.lang === 'en', JSON.stringify(r));
  r = await open('zh-CN', 'Asia/Shanghai', 'en'); ok('a visitor who chose English keeps English', r.lang === 'en', JSON.stringify(r));
  r = await open('en-GB', 'Europe/London', 'zh-CN'); ok('a visitor who chose Chinese keeps Chinese', r.lang === 'zh-CN', JSON.stringify(r));
  console.log(bad ? `\n${bad} FAILED` : '\nall language checks passed');
}
