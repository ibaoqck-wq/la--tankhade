(function (root) {
  'use strict';

  const verifiedOn = '2026-12-13';
  const exact = (host, source) => Object.freeze({ host, scope: 'exact', source, verifiedOn });
  const identity = (id, name, aliases, domains) => Object.freeze({
    id, name, aliases: Object.freeze(aliases), domains: Object.freeze(domains)
  });

  const sasoServices = 'https://www.saso.gov.sa/index.html';
  const tahqaqAnnouncement = 'https://nca.gov.sa/ar/news/tahqaq-service/';

  const registry = Object.freeze([
    identity('vehicle-inspection', 'الفحص الفني الدوري للمركبات',
      ['الفحص الفني الدوري', 'مركز سلامة المركبات', 'periodic technical inspection', 'vsafety'], [
        exact('pti.saso.gov.sa', 'https://pti.saso.gov.sa/apt/')
      ]),
    identity('saso', 'الهيئة السعودية للمواصفات والمقاييس والجودة', ['المواصفات السعودية', 'saso'], [
      exact('saso.gov.sa', 'https://saso.gov.sa/index.html'),
      exact('www.saso.gov.sa', sasoServices),
      exact('e.saso.gov.sa', sasoServices)
    ]),
    identity('absher', 'منصة أبشر', ['أبشر', 'absher'], [
      exact('absher.sa', 'https://absher.sa/'),
      exact('www.absher.sa', 'https://www.absher.sa/portal/landing.html')
    ]),
    identity('national-portal', 'المنصة الوطنية الموحدة', ['المنصة الوطنية الموحدة', 'Saudi National Portal'], [
      exact('my.gov.sa', 'https://my.gov.sa/ar/services/398352')
    ]),
    identity('nafath', 'النفاذ الوطني الموحد «نفاذ»', ['النفاذ الوطني الموحد', 'نفاذ', 'nafath'], [
      exact('www.iam.gov.sa', 'https://www.iam.gov.sa/ar/index.html')
    ]),
    identity('sdaia', 'الهيئة السعودية للبيانات والذكاء الاصطناعي', ['سدايا', 'sdaia'], [
      exact('sdaia.gov.sa', 'https://sdaia.gov.sa/ar/Pages/default.aspx')
    ]),
    identity('nca', 'الهيئة الوطنية للأمن السيبراني', ['الهيئة الوطنية للأمن السيبراني', 'nca'], [
      exact('nca.gov.sa', tahqaqAnnouncement)
    ]),
    identity('haseen', 'البوابة الوطنية لخدمات الأمن السيبراني «حصين»', ['حصين', 'خدمة تحقق', 'haseen', 'tahqaq'], [
      exact('haseen.gov.sa', tahqaqAnnouncement),
      exact('tahqaq.haseen.gov.sa', tahqaqAnnouncement)
    ]),
    identity('sama', 'البنك المركزي السعودي', ['البنك المركزي السعودي', 'مؤسسة النقد العربي السعودي', 'sama'], [
      exact('sama.gov.sa', 'https://sama.gov.sa/ar-sa/portalservices/pages/contactus.aspx'),
      exact('www.sama.gov.sa', 'https://www.sama.gov.sa/ar-sa/portalservices/pages/contactus.aspx')
    ]),
    identity('cst', 'هيئة الاتصالات والفضاء والتقنية', ['هيئة الاتصالات والفضاء والتقنية', 'cst'], [
      exact('cst.gov.sa', 'https://cst.gov.sa/knowledge-center/user-awareness/SMS-fraud'),
      exact('www.cst.gov.sa', 'https://www.cst.gov.sa/knowledge-center/user-awareness/SMS-fraud')
    ]),
    identity('cma', 'هيئة السوق المالية', ['هيئة السوق المالية', 'capital market authority'], [
      exact('cma.gov.sa', 'https://cma.gov.sa/en/Market/AuthorisedPersons/Pages/default.aspx')
    ]),
    identity('alrajhi-bank', 'مصرف الراجحي', ['مصرف الراجحي', 'alrajhi bank', 'alrajhibank'], [
      exact('www.alrajhibank.com.sa', 'https://www.alrajhibank.com.sa/')
    ]),
    identity('riyad-bank', 'بنك الرياض', ['بنك الرياض', 'Riyad Bank', 'riyadbank'], [
      exact('www.riyadbank.com', 'https://www.riyadbank.com/')
    ]),
    identity('alinma-bank', 'مصرف الإنماء', ['مصرف الإنماء', 'Alinma Bank', 'alinma'], [
      exact('alinma.com', 'https://www.alinma.com/'),
      exact('www.alinma.com', 'https://www.alinma.com/')
    ]),
    identity('spl', 'البريد السعودي | سبل', ['البريد السعودي', 'سبل', 'Saudi Post', 'SPL Online', 'splonline'], [
      exact('splonline.com.sa', 'https://splonline.com.sa/ar/'),
      exact('portal.splonline.com.sa', 'https://portal.splonline.com.sa/ar/caution/')
    ])
  ]);

  if (typeof module === 'object' && module.exports) module.exports = registry;
  else root.AuthorityRegistry = registry;
})(globalThis);
