(() => {
  const checklist = document.getElementById('ambassador-checklist');
  if (!checklist) return;

  const storageKey = 'la_tankhade_ambassador_steps_v1';
  const steps = [...checklist.querySelectorAll('input[type="checkbox"]')];
  const status = document.getElementById('ambassador-progress');
  let storageAvailable = true;

  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || '[]');
    if (Array.isArray(saved)) {
      for (const step of steps) step.checked = saved.includes(step.id);
    }
  } catch (_) {
    storageAvailable = false;
  }

  function showProgress() {
    const count = steps.filter((step) => step.checked).length;
    status.textContent = `الخطوات المكتملة: ${count} من ${steps.length}. ${storageAvailable ? 'يُحفظ التقدم على هذا الجهاز.' : 'يبقى التقدّم حتى تغلق هذه الصفحة.'}`;
  }

  checklist.addEventListener('change', () => {
    const checked = steps.filter((step) => step.checked).map((step) => step.id);
    try {
      localStorage.setItem(storageKey, JSON.stringify(checked));
      storageAvailable = true;
    } catch (_) {
      storageAvailable = false;
    }
    showProgress();
  });
  showProgress();
})();
