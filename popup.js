document.addEventListener("DOMContentLoaded", () => {
  const providerSelect = document.getElementById("provider");
  const saveBtn = document.getElementById("saveKey");
  const apiKeyInput = document.getElementById("apiKey");
  const apiKeyLabel = document.getElementById("apiKeyLabel");
  const apiHint = document.getElementById("apiHint");
  const modelGroup = document.getElementById("modelGroup");
  const modelSelect = document.getElementById("modelSelect");
  const modelHint = document.getElementById("modelHint");
  const refreshModelsBtn = document.getElementById("refreshModels");
  const getAnswersBtn = document.getElementById("getAnswers");
  const statusEl = document.getElementById("status");
  const resultsEl = document.getElementById("results");

  const providerConfig = {
    groq: {
      storageKey: "groqApiKey",
      label: "Groq API Key",
      placeholder: "Enter your Groq API key",
      hint: "Free at groq.com. Key is stored locally."
    },
    openrouter: {
      storageKey: "openRouterApiKey",
      label: "OpenRouter API Key",
      placeholder: "Enter your OpenRouter API key",
      hint: "Create a key at openrouter.ai. Key is stored locally."
    }
  };

  initialize();

  async function initialize() {
    const stored = await chrome.storage.sync.get([
      "provider",
      "groqApiKey",
      "openRouterApiKey",
      "openRouterModel"
    ]);

    providerSelect.value = stored.provider || "groq";
    applyProviderState(stored);

    if (stored.openRouterModel) {
      modelSelect.dataset.savedValue = stored.openRouterModel;
    }

    if (providerSelect.value === "openrouter") {
      await ensureOpenRouterModelsLoaded({ silent: true });
    }
  }

  providerSelect.addEventListener("change", async () => {
    const provider = providerSelect.value;
    await chrome.storage.sync.set({ provider });
    const stored = await chrome.storage.sync.get([
      "groqApiKey",
      "openRouterApiKey",
      "openRouterModel"
    ]);
    applyProviderState({ provider, ...stored });

    if (provider === "openrouter") {
      await ensureOpenRouterModelsLoaded({ silent: true });
    }
  });

  saveBtn.addEventListener("click", async () => {
    const key = apiKeyInput.value.trim();
    if (!key) {
      setStatus("Please enter an API key.", "error");
      return;
    }

    const provider = providerSelect.value;
    const storageKey = providerConfig[provider].storageKey;
    await chrome.storage.sync.set({ [storageKey]: key, provider });

    saveBtn.textContent = "Saved!";
    saveBtn.classList.add("saved");
    setTimeout(() => {
      saveBtn.textContent = "Save";
      saveBtn.classList.remove("saved");
    }, 2000);

    if (provider === "openrouter") {
      await ensureOpenRouterModelsLoaded({ forceRefresh: true, silent: true });
    }
  });

  refreshModelsBtn.addEventListener("click", async () => {
    await ensureOpenRouterModelsLoaded({ forceRefresh: true });
  });

  modelSelect.addEventListener("change", async () => {
    await chrome.storage.sync.set({ openRouterModel: modelSelect.value });
  });

  // Get Answers flow
  getAnswersBtn.addEventListener("click", async () => {
    resultsEl.innerHTML = "";
    setStatus("Scraping quiz questions...", "");

    const { provider = "groq", groqApiKey, openRouterApiKey, openRouterModel } =
      await chrome.storage.sync.get([
        "provider",
        "groqApiKey",
        "openRouterApiKey",
        "openRouterModel"
      ]);

    const apiKey = provider === "openrouter" ? openRouterApiKey : groqApiKey;
    if (!apiKey) {
      setStatus(`Please save your ${provider === "openrouter" ? "OpenRouter" : "Groq"} API key first.`, "error");
      return;
    }

    if (provider === "openrouter" && !openRouterModel) {
      setStatus("Please select an OpenRouter model first.", "error");
      return;
    }

    // 2. Get active tab and scrape questions
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.url || !tab.url.includes("coursera.org/")) {
      setStatus("Please navigate to a Coursera quiz page.", "error");
      return;
    }

    let quizData;
    try {
      quizData = await chrome.tabs.sendMessage(tab.id, { action: "scrapeQuiz" });
    } catch (e) {
      // Content script not loaded — inject it and retry
      try {
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          files: ["content.js"]
        });
        quizData = await chrome.tabs.sendMessage(tab.id, { action: "scrapeQuiz" });
      } catch (e2) {
        setStatus("Could not connect to the page. Try refreshing.", "error");
        return;
      }
    }

    if (!quizData || !quizData.success || quizData.questions.length === 0) {
      setStatus("No quiz questions found on this page.", "error");
      return;
    }

    setStatus(`Found ${quizData.questions.length} questions. Getting answers...`, "");
    getAnswersBtn.disabled = true;

    // 3. Send to background for provider API call
    try {
      const answers = await chrome.runtime.sendMessage({
        action: "getAnswers",
        questions: quizData.questions,
        apiKey,
        provider,
        model: provider === "openrouter" ? openRouterModel : undefined
      });

      if (answers.error) {
        setStatus("API error: " + answers.error, "error");
        getAnswersBtn.disabled = false;
        return;
      }

      // 4. Display results in popup AND inject into the page
      displayResults(quizData.questions, answers.answers);

      // Send answers to content script to show on page
      try {
        await chrome.tabs.sendMessage(tab.id, {
          action: "showAnswers",
          questions: quizData.questions,
          answers: answers.answers
        });
      } catch (_) { /* page may have navigated */ }

      setStatus("Answers shown on page! You can close this popup.", "success");
    } catch (e) {
      setStatus("Failed to get answers: " + e.message, "error");
    }

    getAnswersBtn.disabled = false;
  });

  function applyProviderState(stored) {
    const provider = stored.provider || providerSelect.value || "groq";
    const config = providerConfig[provider];
    apiKeyLabel.textContent = config.label;
    apiKeyInput.placeholder = config.placeholder;
    apiKeyInput.value = stored[config.storageKey] || "";
    apiHint.textContent = config.hint;

    const showModels = provider === "openrouter";
    modelGroup.classList.toggle("hidden", !showModels);
    modelHint.textContent = showModels
      ? "Load models from OpenRouter, then choose the one you want to use."
      : "";
  }

  async function ensureOpenRouterModelsLoaded(options = {}) {
    const { forceRefresh = false, silent = false } = options;
    const { openRouterApiKey, openRouterModel } = await chrome.storage.sync.get([
      "openRouterApiKey",
      "openRouterModel"
    ]);

    if (!openRouterApiKey) {
      populateModelOptions([], openRouterModel);
      if (!silent) {
        setStatus("Save your OpenRouter API key to load models.", "error");
      }
      return;
    }

    if (!forceRefresh && modelSelect.options.length > 1) {
      if (openRouterModel) {
        modelSelect.value = openRouterModel;
      }
      return;
    }

    refreshModelsBtn.disabled = true;
    modelHint.textContent = "Loading models from OpenRouter...";

    try {
      const response = await chrome.runtime.sendMessage({
        action: "getOpenRouterModels",
        apiKey: openRouterApiKey
      });

      if (response.error) {
        throw new Error(response.error);
      }

      populateModelOptions(response.models || [], openRouterModel);
      modelHint.textContent = `Loaded ${(response.models || []).length} models from OpenRouter.`;
      if (!silent) {
        setStatus("OpenRouter models updated.", "success");
      }
    } catch (error) {
      populateModelOptions([], openRouterModel);
      modelHint.textContent = "Could not load models from OpenRouter.";
      if (!silent) {
        setStatus(error.message, "error");
      }
    } finally {
      refreshModelsBtn.disabled = false;
    }
  }

  function populateModelOptions(models, selectedModel) {
    modelSelect.innerHTML = "";

    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = models.length > 0
      ? "Select an OpenRouter model"
      : "No models loaded";
    modelSelect.appendChild(placeholder);

    models.forEach(model => {
      const option = document.createElement("option");
      option.value = model.id;
      option.textContent = formatModelOption(model);
      modelSelect.appendChild(option);
    });

    if (selectedModel && models.some(model => model.id === selectedModel)) {
      modelSelect.value = selectedModel;
    } else {
      modelSelect.value = "";
    }
  }

  function formatModelOption(model) {
    const context = model.contextLength
      ? `${Math.round(model.contextLength / 1000)}k ctx`
      : null;
    return [model.name, context].filter(Boolean).join(" - ");
  }

  function setStatus(msg, type) {
    statusEl.textContent = msg;
    statusEl.className = type || "";
  }

  function displayResults(questions, answers) {
    resultsEl.innerHTML = "";

    questions.forEach((q, i) => {
      const card = document.createElement("div");
      card.className = "question-card";

      const answer = answers[i] || { answer: "No answer available", explanation: "" };

      let optionsHtml = "";
      if (q.options.length > 0) {
        const answerTexts = Array.isArray(answer.answer) ? answer.answer : [answer.answer];
        optionsHtml = '<ul class="q-options">' +
          q.options.map(opt => {
            const isCorrect = answerTexts.some(a =>
              opt.toLowerCase().includes(a.toLowerCase()) ||
              a.toLowerCase().includes(opt.toLowerCase())
            );
            return `<li class="${isCorrect ? 'correct' : ''}">${escapeHtml(opt)}</li>`;
          }).join("") +
          "</ul>";
      }

      card.innerHTML = `
        <div class="q-header">Question ${q.number}</div>
        <div class="q-text">${escapeHtml(q.text)}</div>
        ${optionsHtml}
        <div class="answer-box">
          <strong>Answer:</strong>
          ${escapeHtml(Array.isArray(answer.answer) ? answer.answer.join(", ") : answer.answer)}
          ${answer.explanation ? "<br><em>" + escapeHtml(answer.explanation) + "</em>" : ""}
        </div>
      `;

      resultsEl.appendChild(card);
    });
  }

  function escapeHtml(text) {
    const div = document.createElement("div");
    div.textContent = text;
    return div.innerHTML;
  }
});
