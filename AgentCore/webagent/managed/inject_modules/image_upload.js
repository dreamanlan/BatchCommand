(function () {
  'use strict';

  if (window.AgentImageUpload) {
    console.warn('[image-upload] existing module retained');
    return;
  }

  const records = new Map();
  const api = {};
  const taskInputEvents = new WeakSet();

  function log(error) {
    console.warn('[image-upload]', String(error));
  }

  async function report(record, status, error) {
    const raw = await record.transport.reportImageUploadState(
      record.task, status, error || '');
    const result = JSON.parse(raw);
    if (!result || result.task_id !== record.task.task_id ||
        result.status !== status) {
      throw new Error('Image upload state acknowledgement mismatch');
    }
    return result;
  }

  function hasConsumer(record) {
    const monitor = window.AgentAPI && window.AgentAPI.metadsl;
    const bridge = window.MetaDSLBridge;
    const mainConsumer = !!monitor && monitor.metadslWorker === record.transport;
    const singlePageConsumer = !!bridge &&
      typeof bridge.isImageUploadConsumer === 'function' &&
      bridge.isImageUploadConsumer(record.transport) === true;
    return (mainConsumer || singlePageConsumer) &&
      typeof record.transport.queueImageUploadTask === 'function' &&
      typeof api.executeQueuedTask === 'function';
  }

  async function fail(record, error) {
    record.phase = 'failed';
    record.error = String(error);
    try {
      await report(record, 'failed', record.error);
    } catch (reportError) {
      record.phase = 'indeterminate';
      log(reportError);
    }
    return false;
  }

  async function accept(record) {
    if (!hasConsumer(record)) {
      return fail(record, 'Image upload queue consumer or executor unavailable; no text sent');
    }
    try {
      await report(record, 'accepted', '');
    } catch (error) {
      record.phase = 'indeterminate';
      record.error = String(error);
      log(error);
      return false;
    }
    record.phase = 'accepted';
    if (!record.transport.isImageUploadTaskTarget(record.task)) {
      record.phase = 'indeterminate';
      record.error = 'Origin changed after acceptance; no upload started';
      log(record.error);
      return false;
    }
    if (!hasConsumer(record)) {
      return fail(record, 'Image upload consumer became unavailable');
    }
    try {
      if (!record.transport.queueImageUploadTask(record.task)) {
        return fail(record, 'Image upload queue rejected task');
      }
    } catch (error) {
      return fail(record, error);
    }
    record.phase = 'queued';
    return true;
  }

  api.receiveTask = function (task, transport) {
    if (!task || typeof task.task_id !== 'string' || !task.task_id.trim() ||
        !transport || typeof transport.isImageUploadTaskTarget !== 'function' ||
        typeof transport.reportImageUploadState !== 'function' ||
        !transport.isImageUploadTaskTarget(task)) {
      log('Image upload task origin or transport rejected');
      return Promise.resolve(false);
    }
    const existing = records.get(task.task_id);
    if (existing) {
      if (existing.transport !== transport ||
          existing.task.agentId !== task.agentId ||
          existing.task.page_instance_id !== task.page_instance_id ||
          existing.task.page_url !== task.page_url) {
        log('Duplicate image upload task identity mismatch');
        return Promise.resolve(false);
      }
      return existing.promise;
    }
    if (records.size >= 128) {
      const rejected = { transport: transport, task: Object.freeze({
        task_id: task.task_id,
        agentId: task.agentId,
        page_instance_id: task.page_instance_id,
        page_url: task.page_url
      }) };
      return fail(rejected, 'Image upload receiver capacity exhausted');
    }
    const record = {
      transport: transport,
      task: Object.freeze({
        task_id: task.task_id,
        agentId: task.agentId,
        page_instance_id: task.page_instance_id,
        page_url: task.page_url
      }),
      phase: 'receiving',
      error: '',
      promise: null
    };
    records.set(task.task_id, record);
    record.promise = Promise.resolve().then(function () {
      return accept(record);
    }).catch(function (error) {
      record.phase = 'indeterminate';
      record.error = String(error);
      log(error);
      return false;
    });
    return record.promise;
  };

  function readStatus(record, raw) {
    const result = JSON.parse(raw);
    if (!result || result.task_id !== record.task.task_id ||
        !['running', 'succeeded', 'failed', 'indeterminate'].includes(result.status)) {
      throw new Error('Image upload execution status mismatch');
    }
    return result;
  }

  api.executeQueuedTask = function (task, guards) {
    const record = task && records.get(task.task_id);
    if (!record || record.task.agentId !== task.agentId ||
        record.task.page_instance_id !== task.page_instance_id ||
        record.task.page_url !== task.page_url) {
      log('Image upload execution identity rejected');
      return Promise.resolve(false);
    }
    if (record.executionPromise) return record.executionPromise;
    if (record.phase !== 'queued') return Promise.resolve(false);
    if (window.agent_auto_send_owner) {
      return fail(record, 'Another automatic send owns the page; no upload started');
    }
    const sendOwner = Object.freeze({ task_id: task.task_id });
    window.agent_auto_send_owner = sendOwner;
    record.sendOwner = sendOwner;
    record.guards = guards && Object.freeze({
      isCurrent: guards.isCurrent,
      canSend: guards.canSend
    });
    record.executionPromise = Promise.resolve().then(async function () {
      const transport = record.transport;
      function ready() {
        return window.agent_auto_send_owner === sendOwner && record.guards &&
          typeof record.guards.isCurrent === 'function' &&
          typeof record.guards.canSend === 'function' &&
          transport.isImageUploadTaskTarget(record.task) === true &&
          hasConsumer(record) &&
          record.guards.isCurrent() === true &&
          record.guards.canSend() === true;
      }
      if (typeof transport.claimImageUploadExecution !== 'function' ||
          typeof transport.startImageUploadExecution !== 'function' ||
          typeof transport.getImageUploadStatus !== 'function' || !ready()) {
        return fail(record, 'Image upload execution prerequisites rejected; no upload started');
      }
      record.phase = 'claiming';
      const claimed = readStatus(record,
        await transport.claimImageUploadExecution(record.task));
      if (claimed.status !== 'running') {
        throw new Error('Image upload execution claim not confirmed');
      }
      if (!ready()) {
        return fail(record, 'Image upload guard changed after claim; no start requested');
      }
      // Install the running guard before requesting asynchronous server execution.
      record.phase = 'running';
      let status = readStatus(record,
        await transport.startImageUploadExecution(record.task));
      // This only bounds page waiting; it does not cancel or retry server execution.
      const deadline = Date.now() + 120000;
      while (status.status === 'running') {
        if (status.local_execution != null) {
          if (record.localSendStarted) {
            throw new Error('Local image send already attempted; do not resend');
          }
          let outcome = 'failed';
          let outcomeError = '';
          try {
            const execution = status.local_execution;
            const commands = window.AgentLLM && window.AgentLLM.strictImageCommands;
            if (!execution || typeof execution.command !== 'string' ||
                !execution.command.trim() ||
                !execution.message || typeof execution.message !== 'object' ||
                Array.isArray(execution.message) ||
                !commands ||
                !Object.prototype.hasOwnProperty.call(commands, execution.command) ||
                typeof commands[execution.command] !== 'function') {
              throw new Error('Strict local image command or receiver rejected');
            }
            const sendStrictCommand = commands[execution.command];
            if (!ready()) {
              throw new Error('Local image send guard rejected before invocation');
            }
            record.localSendStarted = true;
            const result = await sendStrictCommand(
              execution.message, ready);
            if (result && result.success === true && result.submitted === true) {
              outcome = 'succeeded';
            } else {
              outcome = 'indeterminate';
              outcomeError = 'Strict local image send result not confirmed; do not resend';
            }
          } catch (error) {
            outcome = record.localSendStarted ? 'indeterminate' : 'failed';
            if (error && error.submitted === false &&
                error.imageUploadStatus === 'failed') {
              outcome = 'failed';
            }
            if (error && (error.submitted === true ||
                error.imageUploadStatus === 'indeterminate')) {
              outcome = 'indeterminate';
            }
            outcomeError = String(error);
          }
          record.localOutcome = Object.freeze({
            status: outcome, error: outcomeError
          });
          try {
            status = await report(record, outcome, outcomeError);
          } catch (error) {
            throw new Error('Local image outcome=' + outcome +
              '; acknowledgement unavailable; do not resend: ' + String(error));
          }
          break;
        }
        if (Date.now() >= deadline) {
          throw new Error('Image upload result wait expired; query status, do not resend');
        }
        await new Promise(function (resolve) { setTimeout(resolve, 1000); });
        status = readStatus(record,
          await transport.getImageUploadStatus(record.task));
      }
      record.phase = status.status;
      record.error = status.error || '';
      if (record.phase !== 'succeeded') log(record.error || record.phase);
      return record.phase === 'succeeded';
    }).catch(function (error) {
      // A missing handshake reply does not prove that delivery or execution failed.
      record.phase = 'indeterminate';
      record.error = String(error);
      log(error);
      return false;
    }).finally(function () {
      try {
        if (typeof record.releaseTaskInput === 'function') record.releaseTaskInput();
      } finally {
        record.releaseTaskInput = null;
        record.guards = null;
        if (window.agent_auto_send_owner === sendOwner) {
          window.agent_auto_send_owner = null;
        }
        record.sendOwner = null;
      }
    });
    return record.executionPromise;
  };

  api.canExecuteTask = function (taskId) {
    const record = records.get(taskId);
    if (!record || !record.sendOwner ||
        window.agent_auto_send_owner !== record.sendOwner) return false;
    if (!record || record.phase !== 'running' || !record.guards ||
        typeof record.guards.isCurrent !== 'function' ||
        typeof record.guards.canSend !== 'function') {
      return false;
    }
    try {
      return record.transport.isImageUploadTaskTarget(record.task) === true &&
        hasConsumer(record) &&
        record.guards.isCurrent() === true &&
        record.guards.canSend() === true;
    } catch (error) {
      log(error);
      return false;
    }
  };
  api.isTaskInputEvent = function (event) {
    return !!event && event.isTrusted === false &&
      event.type === 'input' && taskInputEvents.has(event);
  };

  api.prepareTaskInput = function (taskId, element, text) {
    const record = records.get(taskId);
    if (!record || api.canExecuteTask(taskId) !== true ||
        !element || element.ownerDocument !== document || !element.isConnected ||
        typeof text !== 'string') {
      throw new Error('Task input ownership guard rejected');
    }
    const existing = ('value' in element ? element.value : element.textContent) || '';
    if (existing.trim() || record.taskInput) {
      throw new Error('Task input must be empty and unclaimed');
    }
    const ownership = { element: element, text: text, revoked: false };
    record.taskInput = ownership;
    function revoke(event) {
      if (!api.isTaskInputEvent(event)) ownership.revoked = true;
    }
    element.addEventListener('input', revoke, true);
    element.addEventListener('keydown', revoke, true);
    record.releaseTaskInput = function () {
      ownership.revoked = true;
      element.removeEventListener('input', revoke, true);
      element.removeEventListener('keydown', revoke, true);
      record.taskInput = null;
    };
  };

  api.ownsTaskInput = function (taskId, element) {
    const record = records.get(taskId);
    const ownership = record && record.taskInput;
    if (!record || record.phase !== 'running' || !ownership ||
        ownership.revoked || ownership.element !== element ||
        !element || !element.isConnected ||
        !record.transport.isImageUploadTaskTarget(record.task)) {
      return false;
    }
    const current = ('value' in element ? element.value : element.textContent) || '';
    return current === ownership.text;
  };

  api.dispatchTaskInputEvent = function (taskId, element) {
    const record = records.get(taskId);
    if (!record || !record.transport.isImageUploadTaskTarget(record.task) ||
        typeof api.canExecuteTask !== 'function' ||
        api.canExecuteTask(taskId) !== true ||
        !element || element.ownerDocument !== document || !element.isConnected) {
      throw new Error('Task input event guard rejected');
    }
    const event = new Event('input', { bubbles: true });
    taskInputEvents.add(event);
    try {
      element.dispatchEvent(event);
    } finally {
      taskInputEvents.delete(event);
    }
  };

  window.AgentImageUpload = api;
})();
