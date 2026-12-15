// Shared by the Hosting build and the existing hash router. Only editorial constants enter the head.
(() => {
  'use strict';
  const origin = 'https://factaiwrite.web.app';
  const pages = {
    home: ['AI가 쓴 글도, 내가 쓴 것처럼', '논문, 자기소개서, 네이버 블로그, PPT 원고의 문체와 띄어쓰기를 FactAI 자체 한국어 교정 엔진으로 다듬어 보세요.'],
    editor: ['한국어 문서 편집실', '원문을 입력하거나 파일에서 불러와 띄어쓰기와 표현을 검토하고 원하는 수정만 적용하세요.'],
    about: ['서비스 소개', 'FactAIwrite가 한국어 문장의 수정 이유를 보여주는 방식과 작성자가 직접 확인해야 할 점을 안내합니다.'],
    help: ['문서 편집 이용 안내', 'TXT·DOCX·PDF 가져오기부터 수정 제안 비교, 결과 복사와 보관까지 편집 순서를 확인하세요.'],
    login: ['로그인', 'FactAIwrite 회원 계정에 로그인하는 화면입니다.'],
    signup: ['회원가입', 'FactAIwrite 계정을 만들고 회원 서비스를 시작하는 화면입니다.'],
    account: ['마이페이지', '프로필과 계정 정보를 관리하는 화면입니다.'],
    history: ['문서 보관함', '직접 보관한 문서와 편집 이력을 확인하는 화면입니다.'],
    result: ['편집 결과', '현재 작업에서 선택해 적용한 수정 결과를 확인하는 화면입니다.'],
    models: ['신경망 실행 정보', '현재 편집 작업의 모델 실행 요약을 확인하는 화면입니다.'],
    pricing: ['요금제 안내', 'FactAIwrite의 이용 플랜을 확인하는 화면입니다.'],
    billing: ['요금제 관리', '계정의 플랜과 결제 관련 정보를 확인하는 화면입니다.'],
    usage: ['내 사용량', '계정의 문서 분석 이용량을 확인하는 화면입니다.'],
    settings: ['문체 설정', '문서 편집에 사용할 기본 설정을 관리하는 화면입니다.'],
    privacy: ['개인정보 및 동의', '문서 보관과 선택 통계에 대한 안내를 읽고 동의를 관리하는 화면입니다.'],
    support: ['고객 문의', '서비스 이용에 필요한 도움을 요청하는 화면입니다.'],
    error: ['페이지 안내', '요청한 화면을 찾을 수 없습니다. 서비스 홈에서 다시 시작해 주세요.']
  };
  const publicPages = ['home', 'editor', 'about', 'help'];
  const path = id => id === 'home' ? '/' : '/pages/' + id + '/';
  function resolve(route) {
    if (!route) return 'home';
    if (['source', 'guide', 'analysis'].includes(route)) return 'editor';
    return Object.hasOwn(pages, route) ? route : 'error';
  }
  function metadata(id) {
    const brand = id === 'home' ? 'FactAI' : 'FactAIwrite';
    const [label, description] = pages[id], title = label + ' · ' + brand, url = origin + path(id);
    const image = origin + '/share-card.png', alt = 'FactAIwrite 한국어 문서 편집실';
    return {title, url, description, names: {description, robots: publicPages.includes(id) ? 'index,follow' : 'noindex,nofollow',
      'twitter:card': 'summary_large_image', 'twitter:title': title, 'twitter:description': description,
      'twitter:image': image, 'twitter:image:alt': alt},
      properties: {'og:site_name': brand, 'og:locale': 'ko_KR', 'og:type': 'website', 'og:title': title,
        'og:description': description, 'og:url': url, 'og:image': image, 'og:image:type': 'image/png',
        'og:image:width': '1200', 'og:image:height': '630', 'og:image:alt': alt},
      schema: {'@context': 'https://schema.org', '@type': id === 'home' ? 'WebSite' : id === 'about' ? 'AboutPage' : 'WebPage',
        name: id === 'home' ? brand : label, url, description, inLanguage: 'ko'}};
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {pages, publicPages, path, metadata, origin};
    return;
  }
  let previous;
  // A direct page request has no fragment. Legacy bookmarks and in-tab navigation do.
  function entry() {
    return location.hash.slice(1).split('?')[0] || location.pathname.match(/^\/pages\/([a-z]+)\/?$/)?.[1] || 'home';
  }
  function update(route) {
    const id = resolve(route);
    // Keep the HTTP path shareable as the user navigates, without reloading their document.
    // The account dialog uses a fragment on the current page so Back fires hashchange.
    if (id !== 'account' && (location.origin === origin || location.pathname.startsWith('/pages/')) &&
        location.pathname !== path(id)) {
      history.replaceState(history.state, '', path(id) + location.search + location.hash);
    }
    if (previous === id) return;
    previous = id;
    const m = metadata(id);
    document.title = m.title;
    document.querySelector('link[rel=canonical]').href = m.url;
    for (const [attr, tags] of [['name', m.names], ['property', m.properties]]) {
      for (const [key, value] of Object.entries(tags)) document.querySelector('meta[' + attr + '="' + key + '"]').content = value;
    }
    document.querySelector('#page-schema').textContent = JSON.stringify(m.schema);
  }
  window.FactSEO = Object.freeze({entry, update});
})();
