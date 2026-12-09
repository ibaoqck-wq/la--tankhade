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
    status.textContent = `أكملت ${count} من ${steps.length} خطوات. ${storageAvailable ? 'يُحفظ التقدم على هذا الجهاز.' : 'التقدم متاح في هذه الصفحة فقط.'}`;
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
