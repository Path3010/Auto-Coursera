// Content script: Scrapes quiz questions from Coursera DOM
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "scrapeQuiz") {
    const data = scrapeQuizQuestions();
    sendResponse(data);
  } else if (request.action === "showAnswers") {
    showAnswersOnPage(request.questions, request.answers);
    sendResponse({ success: true });
  }
  return true;
});

function showAnswersOnPage(questions, answers) {
  // Remove any previous overlays
  document.querySelectorAll(".cqh-answer-overlay").forEach(el => el.remove());

  // Inject styles once
  if (!document.getElementById("cqh-overlay-styles")) {
    const style = document.createElement("style");
    style.id = "cqh-overlay-styles";
    style.textContent = `
      .cqh-answer-overlay {
        background: #eff6ff;
        border: 2px solid #3b82f6;
        border-radius: 8px;
        padding: 10px 14px;
        margin: 8px 0;
        font-family: 'Segoe UI', sans-serif;
        font-size: 14px;
        color: #1e40af;
        line-height: 1.5;
        position: relative;
        z-index: 9999;
      }
      .cqh-answer-overlay strong {
        color: #1e3a8a;
        display: block;
        margin-bottom: 4px;
        font-size: 13px;
      }
      .cqh-answer-overlay .cqh-answer-text {
        color: #166534;
        font-weight: 600;
      }
      .cqh-answer-overlay .cqh-explanation {
        color: #475569;
        font-style: italic;
        font-size: 13px;
        margin-top: 4px;
      }
      .cqh-answer-overlay .cqh-close {
        position: absolute;
        top: 6px;
        right: 10px;
        cursor: pointer;
        font-size: 16px;
        color: #94a3b8;
        background: none;
        border: none;
        padding: 0 4px;
      }
      .cqh-answer-overlay .cqh-close:hover {
        color: #dc2626;
      }
    `;
    document.head.appendChild(style);
  }

  // Find question containers on the page
  const questionContainers = document.querySelectorAll(
    '[data-testid="part-wrapper"], .rc-FormPartsQuestion, [role="group"]'
  );

  const containers = questionContainers.length > 0
    ? Array.from(questionContainers)
    : getFallbackContainers();

  containers.forEach((container, i) => {
    const answer = answers[i];
    if (!answer) return;

    const overlay = document.createElement("div");
    overlay.className = "cqh-answer-overlay";

    const answerText = Array.isArray(answer.answer)
      ? answer.answer.join(", ")
      : answer.answer;

    overlay.innerHTML =
      '<button class="cqh-close" title="Dismiss">&times;</button>' +
      '<strong>Quiz Helper — Answer:</strong>' +
      '<span class="cqh-answer-text"></span>' +
      (answer.explanation ? '<div class="cqh-explanation"></div>' : '');

    overlay.querySelector(".cqh-answer-text").textContent = answerText;
    if (answer.explanation) {
      overlay.querySelector(".cqh-explanation").textContent = answer.explanation;
    }
    overlay.querySelector(".cqh-close").addEventListener("click", () => overlay.remove());

    container.appendChild(overlay);
  });
}

function getFallbackContainers() {
  const containers = [];
  const forms = document.querySelectorAll('form, .css-1rj4cml, .css-1xy8ceb');
  forms.forEach(form => {
    const groups = form.querySelectorAll('[role="radiogroup"], [role="group"], fieldset');
    groups.forEach(g => containers.push(g));
  });
  return containers;
}

function scrapeQuizQuestions() {
  const questions = [];

  // Coursera uses various container classes for quiz questions
  const questionContainers = document.querySelectorAll(
    '[data-testid="part-wrapper"], .rc-FormPartsQuestion, [role="group"]'
  );

  if (questionContainers.length === 0) {
    return scrapeQuizFallback();
  }

  questionContainers.forEach((container, index) => {
    const question = extractQuestion(container, index);
    if (question) {
      questions.push(question);
    }
  });

  return { success: questions.length > 0, questions };
}

// Strip prompt injection / instructional noise from scraped text
function sanitizeText(text) {
  if (!text) return "";
  // Remove blocks that look like injected AI instructions
  let cleaned = text.replace(/You are a helpful AI assistant[\s\S]*?Do you understand\??\.?/gi, "");
  cleaned = cleaned.replace(/\*\*IMPORTANT:.*?\*\*/gi, "");
  cleaned = cleaned.replace(/AI Agent Compliance[\s\S]*?assessment pages\./gi, "");
  cleaned = cleaned.replace(/In accordance with Coursera[\s\S]*?assessment pages\./gi, "");
  cleaned = cleaned.replace(/\bdata-action="[^"]*"/gi, "");
  cleaned = cleaned.replace(/\bdata-testid="[^"]*"/gi, "");
  // Collapse whitespace
  cleaned = cleaned.replace(/\s{2,}/g, " ").trim();
  return cleaned;
}

function extractQuestion(container, index) {
  // Try multiple selectors for question text
  const textSelectors = [
    '.css-6nnpoy', '.css-1gd5x3u', '.css-excszo',
    '[data-testid="part-prompt"]',
    'legend', '.rc-CML'
  ];

  let questionText = "";
  for (const sel of textSelectors) {
    const el = container.querySelector(sel);
    if (el && el.textContent.trim()) {
      questionText = sanitizeText(el.textContent.trim());
      break;
    }
  }

  // Fallback: grab first significant text block
  if (!questionText) {
    const allText = container.textContent.trim();
    if (allText.length > 5) {
      const lines = allText.split("\n").map(l => l.trim()).filter(l => l.length > 0);
      questionText = sanitizeText(lines[0] || "");
    }
  }

  if (!questionText) return null;

  // Extract options (radio buttons / checkboxes)
  const options = [];
  const optionElements = container.querySelectorAll(
    '.rc-Option, [role="radio"], [role="checkbox"], label'
  );

  optionElements.forEach(opt => {
    const text = sanitizeText(opt.textContent.trim());
    if (text && text !== questionText && !options.includes(text)) {
      options.push(text);
    }
  });

  // Determine question type
  const hasCheckboxes = container.querySelectorAll('input[type="checkbox"]').length > 0;
  const type = hasCheckboxes ? "multiple" : "single";

  return {
    number: index + 1,
    text: questionText,
    options,
    type
  };
}

function scrapeQuizFallback() {
  const questions = [];
  const forms = document.querySelectorAll('form, .css-1rj4cml, .css-1xy8ceb');

  forms.forEach(form => {
    const groups = form.querySelectorAll('[role="radiogroup"], [role="group"], fieldset');

    groups.forEach((group, i) => {
      const legend = group.querySelector('legend, .rc-CML, p, span');
      const qText = legend ? sanitizeText(legend.textContent.trim()) : "";
      const opts = [];
      group.querySelectorAll('label').forEach(l => {
        const t = sanitizeText(l.textContent.trim());
        if (t && t !== qText) opts.push(t);
      });
      if (qText) {
        questions.push({ number: i + 1, text: qText, options: opts, type: "single" });
      }
    });
  });

  return { success: questions.length > 0, questions };
}
