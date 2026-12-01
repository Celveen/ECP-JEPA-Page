const motionPreference = window.matchMedia("(prefers-reduced-motion: reduce)");

function animationTime(seconds) {
  const wholeSeconds = Math.floor(seconds);
  const minutes = Math.floor(wholeSeconds / 60);
  return `${minutes}:${String(wholeSeconds % 60).padStart(2, "0")}`;
}

function connectRolloutCarousel(group, updateGroup) {
  const track = group.querySelector("[data-rollout-set]");
  const filter = group.querySelector("[data-rollout-filter]");
  const paging = group.querySelector("[data-rollout-paging]");
  if (!track || !filter || !paging) return null;

  const slides = [...track.querySelectorAll("[data-task]")];
  const videos = slides.map((slide) => slide.querySelector("video"));
  const radios = [...filter.querySelectorAll("input")];
  let selected = slides.findIndex((slide) => slide.dataset.task === filter.querySelector(":checked").value);
  let active = selected;
  let settleTimer;

  function slideOffset(index) {
    return slides[index].offsetTop - slides[0].offsetTop;
  }

  function fitSlides() {
    if (!track.hasAttribute("data-carousel")) return;
    const height = Math.max(...slides.map((slide) => {
      const caption = slide.lastElementChild;
      return caption.offsetTop + caption.offsetHeight;
    })) + 2;
    if (height === track.clientHeight) return;

    track.style.setProperty("--rollout-frame-size", `${height}px`);
    if (selected > 0) track.scrollTop = slideOffset(selected);
  }

  function setCarousel(enabled) {
    track.toggleAttribute("data-carousel", enabled);
    paging.hidden = !enabled;
    track.tabIndex = enabled ? 0 : -1;
    for (const video of videos) video.loop = !enabled;
    if (enabled) fitSlides();
  }

  function choose(index) {
    active = index;
    selected = index;
    radios.find((radio) => radio.value === slides[index].dataset.task).checked = true;
    updateGroup();
  }

  function settle() {
    if (!track.hasAttribute("data-carousel")) return;
    const nearest = slides.reduce((best, _, index) => {
      const distance = Math.abs(slideOffset(index) - track.scrollTop);
      return distance < Math.abs(slideOffset(best) - track.scrollTop) ? index : best;
    }, 0);
    choose(nearest);
  }

  function waitForSettle() {
    if (active !== -1) {
      active = -1;
      updateGroup();
    }
    window.clearTimeout(settleTimer);
    settleTimer = window.setTimeout(settle, 140);
  }

  function scrollToSlide(index) {
    const smooth = track.hasAttribute("data-carousel") && !motionPreference.matches
      && Math.abs(selected - index) === 1;
    setCarousel(true);
    selected = index;
    const top = slideOffset(index);
    track.scrollTo({ top, behavior: smooth ? "smooth" : "instant" });
    if (Math.abs(track.scrollTop - top) < 1) {
      window.clearTimeout(settleTimer);
      choose(index);
    } else {
      waitForSettle();
    }
  }

  function move(direction) {
    scrollToSlide((selected + direction + slides.length) % slides.length);
  }

  filter.addEventListener("change", (event) => {
    const index = slides.findIndex((slide) => slide.dataset.task === event.target.value);
    if (index !== -1) {
      scrollToSlide(index);
    } else {
      window.clearTimeout(settleTimer);
      setCarousel(false);
      selected = active = -1;
      updateGroup();
    }
  });

  paging.querySelector("[data-rollout-prev]").addEventListener("click", () => move(-1));
  paging.querySelector("[data-rollout-next]").addEventListener("click", () => move(1));
  track.addEventListener("keydown", (event) => {
    if (event.target !== track || !track.hasAttribute("data-carousel")
      || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      move(event.key === "ArrowUp" ? -1 : 1);
    }
  });
  track.addEventListener("scroll", () => {
    if (!track.hasAttribute("data-carousel")) return;
    if (active === -1 || Math.abs(track.scrollTop - slideOffset(active)) >= 1) waitForSettle();
  }, { passive: true });

  if ("ResizeObserver" in window) {
    const observer = new ResizeObserver(fitSlides);
    for (const slide of slides) {
      for (const block of slide.children) observer.observe(block);
    }
  } else {
    window.addEventListener("resize", fitSlides);
    for (const video of videos) video.addEventListener("loadedmetadata", fitSlides);
  }
  setCarousel(selected !== -1);
  if (selected > 0) track.scrollTop = slideOffset(selected);
  filter.hidden = false;

  return {
    canPlay(video) {
      return !track.hasAttribute("data-carousel") || videos[active] === video;
    },
    advance(video) {
      if (track.hasAttribute("data-carousel") && videos[active] === video) move(1);
    }
  };
}

for (const group of document.querySelectorAll("[data-animation-group]")) {
  const button = group.querySelector("[data-animation-toggle]");
  const videos = [...group.querySelectorAll("video.animation")];
  if (!button || !videos[0]?.canPlayType("video/mp4")) continue;
  const visible = new Set();
  const timeline = group.querySelector("[data-animation-timeline]");
  let userPaused;
  let scrubPointer;

  function isPaused() {
    return userPaused ?? motionPreference.matches;
  }

  function updateButton() {
    const paused = isPaused();
    const hasProgress = videos.some((video) => video.currentTime > 0);
    const action = paused ? (hasProgress ? "Resume" : "Play") : "Pause";
    const label = `${action} animation${videos.length > 1 ? "s" : ""}`;

    button.textContent = label;
  }

  function updateVideo(video) {
    if (isPaused() || scrubPointer !== undefined || document.hidden || !visible.has(video)
      || (carousel && !carousel.canPlay(video))) {
      if (!video.paused) video.pause();
      return;
    }

    if (video.paused) {
      video.play().catch((error) => {
        if (error.name === "NotAllowedError" && !isPaused() && visible.has(video)) {
          userPaused = true;
          updateGroup();
        }
      });
    }
  }

  function updateGroup() {
    updateButton();
    videos.forEach(updateVideo);
  }

  const carousel = connectRolloutCarousel(group, updateGroup);
  if (carousel) {
    for (const video of videos) {
      video.addEventListener("ended", () => {
        if (!isPaused() && !document.hidden && visible.has(video)) carousel.advance(video);
      });
    }
  }

  if (timeline) {
    const [video] = videos;
    const scrubber = timeline.querySelector("input");
    const clock = timeline.querySelector("[data-animation-time]");

    function updateTimeline() {
      const duration = video.duration;
      if (!Number.isFinite(duration) || duration <= 0) return;

      scrubber.disabled = false;
      const maximum = String(duration);
      if (scrubber.max !== maximum) scrubber.max = maximum;
      if (scrubPointer === undefined) scrubber.value = String(video.currentTime);

      const positionLabel = animationTime(scrubber.valueAsNumber);
      const durationLabel = animationTime(duration);
      const timeText = `${positionLabel} / ${durationLabel}`;
      if (clock.textContent !== timeText) {
        clock.textContent = timeText;
        scrubber.setAttribute("aria-valuetext", `${positionLabel} of ${durationLabel}`);
      }
      timeline.hidden = false;
    }

    function endScrub(event) {
      if (scrubPointer === undefined || ("pointerId" in event && event.pointerId !== scrubPointer)) return;
      scrubPointer = undefined;
      updateGroup();
    }

    scrubber.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || !event.isPrimary) return;
      scrubPointer = event.pointerId;
      updateVideo(video);
    });
    window.addEventListener("pointerup", endScrub);
    window.addEventListener("pointercancel", endScrub);
    window.addEventListener("blur", endScrub);

    scrubber.addEventListener("input", () => {
      video.currentTime = scrubber.valueAsNumber;
      updateTimeline();
      updateButton();
    });
    video.addEventListener("loadedmetadata", updateTimeline);
    video.addEventListener("timeupdate", updateTimeline);
    updateTimeline();
  }

  const audio = group.querySelector("[data-animation-audio]");
  if (audio) {
    const [video] = videos;

    function updateAudio() {
      audio.textContent = video.muted ? "Unmute" : "Mute";
    }

    audio.addEventListener("click", () => {
      if (video.muted) {
        for (const other of document.querySelectorAll("video.animation")) {
          if (other !== video && !other.muted) other.muted = true;
        }
      }
      video.muted = !video.muted;
      updateAudio();
    });
    video.addEventListener("volumechange", updateAudio);
    updateAudio();
    audio.hidden = false;
  }

  if ("IntersectionObserver" in window) {
    const observer = new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries) {
        if (isIntersecting) visible.add(target);
        else visible.delete(target);
        updateVideo(target);
      }
    }, { threshold: .01 });
    videos.forEach((video) => observer.observe(video));
  } else {
    videos.forEach((video) => visible.add(video));
  }

  button.addEventListener("click", () => {
    userPaused = !isPaused();
    updateGroup();
  });
  motionPreference.addEventListener("change", updateGroup);
  document.addEventListener("visibilitychange", updateGroup);
  button.hidden = false;
  updateGroup();
}

const openingMenu = document.querySelector(".opening-menu");
if (openingMenu) {
  for (const link of openingMenu.querySelectorAll("a")) {
    link.addEventListener("click", () => { openingMenu.open = false; });
  }
  document.addEventListener("click", (event) => {
    if (openingMenu.open && !openingMenu.contains(event.target)) openingMenu.open = false;
  });
  openingMenu.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && openingMenu.open) {
      openingMenu.open = false;
      openingMenu.querySelector("summary").focus();
    }
  });
}

function connectCitation() {
  const section = document.getElementById("bibtex");
  if (!section) return;

  const entry = section.querySelector("code");
  const copy = section.querySelector("[data-copy-bibtex]");
  const status = section.querySelector("[data-citation-status]");
  if (!entry || !copy || !status) return;

  let feedbackTimer;

  copy.addEventListener("click", async () => {
    window.clearTimeout(feedbackTimer);
    status.textContent = "";
    try {
      await navigator.clipboard.writeText(entry.textContent.trim());
      copy.textContent = "Copied";
      status.textContent = "BibTeX copied to the clipboard.";
    } catch {
      const selection = window.getSelection();
      if (!selection) return;
      const range = document.createRange();
      range.selectNodeContents(entry);
      selection.removeAllRanges();
      selection.addRange(range);
      copy.textContent = "Selected";
      status.textContent = "BibTeX selected. Use your copy shortcut.";
    }
    feedbackTimer = window.setTimeout(() => { copy.textContent = "Copy"; }, 2000);
  });
  copy.hidden = false;
}

connectCitation();

function enableScrollReveal() {
  if (motionPreference.matches || !("IntersectionObserver" in window)) return;

  const selector = "[data-scroll-reveal]";
  const blocks = [...document.querySelectorAll(selector)].filter(
    (block) => block.getBoundingClientRect().top >= window.innerHeight
  );
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) reveal(entry.target, true);
    }
  }, { rootMargin: "0px 0px -8% 0px" });

  function reveal(block, animate = false) {
    if (block?.dataset.scrollReveal !== "pending") return;
    block.dataset.scrollReveal = animate ? "revealed" : "";
    observer.unobserve(block);
  }

  function revealFragment() {
    const fragment = location.hash.slice(1);
    if (!fragment || fragment === "main") return;
    const anchor = document.getElementById(fragment);
    reveal(anchor?.closest(selector) ?? anchor?.querySelector(selector));
  }

  for (const block of blocks) {
    block.dataset.scrollReveal = "pending";
    observer.observe(block);
  }

  revealFragment();
  window.addEventListener("hashchange", revealFragment);
  document.addEventListener("focusin", (event) => reveal(event.target.closest(selector)));
  motionPreference.addEventListener("change", (event) => {
    if (event.matches) {
      for (const block of blocks) reveal(block);
    }
  });
}

enableScrollReveal();
