export function startHomeMotion({
  hero,
  rotatingSlot,
  rotatingWord,
  words,
  revealElements,
}: {
  hero: HTMLElement;
  rotatingSlot: HTMLElement | null;
  rotatingWord: HTMLElement | null;
  words: ReadonlyArray<string>;
  revealElements: ReadonlyArray<HTMLElement>;
}) {
  if (typeof IntersectionObserver === "undefined") {
    for (const el of revealElements) el.classList.add("is-visible");
    return () => {};
  }

  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const events = new AbortController();
  const eventOptions = { signal: events.signal };
  let disposed = false;
  let wordIndex = 0;
  let wordInterval: ReturnType<typeof setInterval> | undefined;
  let wordSwapTimeout: ReturnType<typeof setTimeout> | undefined;
  let heroVisible = true;

  if (reducedMotion.matches) {
    for (const el of revealElements) el.classList.add("is-visible");
  }

  const revealObserver = new IntersectionObserver(
    (entries) => {
      if (disposed) return;
      for (const entry of entries) {
        if (entry.isIntersecting) {
          entry.target.classList.add("is-visible");
          revealObserver.unobserve(entry.target);
        }
      }
    },
    { threshold: 0.01, rootMargin: "0px 0px 120px 0px" },
  );

  if (!reducedMotion.matches) {
    for (const el of revealElements) revealObserver.observe(el);
  }

  function advanceWord() {
    if (!rotatingWord || words.length < 2) return;
    if (wordSwapTimeout !== undefined) clearTimeout(wordSwapTimeout);

    if (reducedMotion.matches) {
      wordIndex = (wordIndex + 1) % words.length;
      rotatingWord.textContent = words[wordIndex] ?? "";
      return;
    }

    rotatingWord.classList.add("is-fading");
    wordSwapTimeout = setTimeout(() => {
      wordSwapTimeout = undefined;
      wordIndex = (wordIndex + 1) % words.length;
      rotatingWord.textContent = words[wordIndex] ?? "";
      requestAnimationFrame(() => {
        rotatingWord.classList.remove("is-fading");
      });
    }, 300);
  }

  function stopWordCycle() {
    if (wordInterval !== undefined) {
      clearInterval(wordInterval);
      wordInterval = undefined;
    }
  }

  function syncWordCycle() {
    const shouldCycle =
      !disposed &&
      heroVisible &&
      document.visibilityState === "visible" &&
      !reducedMotion.matches &&
      words.length > 1 &&
      Boolean(rotatingWord);
    if (shouldCycle && wordInterval === undefined) {
      wordInterval = setInterval(advanceWord, 3000);
    } else if (!shouldCycle) {
      stopWordCycle();
    }
  }

  const heroObserver = new IntersectionObserver((entries) => {
    if (disposed) return;
    for (const entry of entries) {
      if (entry.target === hero) heroVisible = entry.isIntersecting;
    }
    syncWordCycle();
  });
  heroObserver.observe(hero);

  if (rotatingSlot && words.length > 1) {
    rotatingSlot.addEventListener(
      "click",
      () => {
        stopWordCycle();
        advanceWord();
        syncWordCycle();
      },
      eventOptions,
    );
  }

  document.addEventListener("visibilitychange", syncWordCycle, eventOptions);
  reducedMotion.addEventListener("change", syncWordCycle, eventOptions);
  syncWordCycle();

  return () => {
    if (disposed) return;
    disposed = true;
    stopWordCycle();
    if (wordSwapTimeout !== undefined) clearTimeout(wordSwapTimeout);
    events.abort();
    heroObserver.disconnect();
    revealObserver.disconnect();
  };
}
