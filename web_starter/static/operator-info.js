// Values come only from the public projection of administrator-managed fields.
export async function applyOperatorInfo(root) {
  try {
    const response = await fetch('/api/operator-info', {credentials:'omit',cache:'no-store'});
    if (!response.ok) throw new Error();
    const info = await response.json();
    if (!info.operator || !info.department || !info.email) throw new Error();
    for (const field of root.querySelectorAll('[data-operator]')) {
      const key = field.dataset.operator;
      const value = key === 'contact' ? [info.department,info.email,info.phone].filter(Boolean).join(' · ') : info[key];
      field.textContent = value || field.dataset.empty || '';
    }
    for (const line of root.querySelectorAll('[data-when-operator]')) {
      line.hidden = !info[line.dataset.whenOperator];
    }
  } catch {
    const note = document.createElement('p');
    note.setAttribute('role','status');
    note.textContent = '최신 운영자 정보를 불러오지 못했습니다. 잠시 후 새로고침해 주세요.';
    root.prepend(note);
  }
}

const legal = document.querySelector('main.policy,main.terms');
if (legal) applyOperatorInfo(legal);
