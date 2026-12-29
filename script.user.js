// ==UserScript==
// @name         LK Intelsib — подсветка просмотренных, «в работе» и повторяющихся тикетов + YouGile
// @namespace    https://lk.intelsib.ru/
// @version      4.3
// @updateURL    https://raw.githubusercontent.com/elizavetamurzakova-dev/intelsib_ticket/main/script.user.js
// @downloadURL  https://raw.githubusercontent.com/elizavetamurzakova-dev/intelsib_ticket/main/script.user.js
// @description  Подсвечивает тикеты, создаёт задачи в YouGile при взятии в работу и завершает их при закрытии тикета.
// @author       you
// @match        https://lk.intelsib.ru/*
// @run-at       document-idle
// @grant        none
// @connect      ru.yougile.com
// ==/UserScript==

(function () {
    'use strict';

    /* ========== Совместимый слой: GM_* или localStorage ========== */
    var GM_getValue = (typeof GM_getValue === 'function') ? GM_getValue : function (k, d) {
        try { var v = localStorage.getItem('tm_' + k); return v == null ? d : v; } catch (e) { return d; }
    };
    var GM_setValue = (typeof GM_setValue === 'function') ? GM_setValue : function (k, v) {
        try { localStorage.setItem('tm_' + k, v); } catch (e) {}
    };

    function waitForJQuery(cb, tries) {
        tries = tries || 0;
        if (window.jQuery) return cb(window.jQuery);
        if (tries > 50) {
            console.warn('[viewed] jQuery не найден');
            return;
        }
        setTimeout(function () { waitForJQuery(cb, tries + 1); }, 100);
    }

    waitForJQuery(function ($) {

        /* ========== Состояние ========== */
        var currentTicketId = null;
        var currentTicketWasViewed = false;
        var currentTicketIsNew = false;
        var modalWasProcessed = false;

        /* ========== YouGile: конфигурация ========== */
        var YG_API = 'https://ru.yougile.com/api-v2';
        var YG_COLUMN_NEW = '3890c18b-78d3-4c0c-80a8-d4e349026560'; // Новые
        var YG_COLUMN_EXP = '10a5a44a-6047-41e1-9099-69bdd712e230'; // Эксперименты (не забывать добавлять в работы ВА!)
        var YG_BOARD = '309fb985-4719-46b4-aa80-ae0568759b0d';      // доска
        var YG_ASSIGNED_ID = GM_getValue('yg_user_id', null);        // ваш userId в YouGile (необязательно)
        var YG_CREATED_TTL_MINUTES = 2;                              // защита от быстрых повторных нажатий (минуты)

        /* ========== Проверка: открыта ли модалка ========== */
        function isModalOpen() {
            var $m = $('#ticketModal');
            if (!$m.length) return false;
            return $m.is(':visible');
        }

        /* ========== Куки ========== */
        function getCookie(name) {
            var m = document.cookie.match('(^|;)\\s*' + name + '\\s*=\\s*([^;]+)');
            return m ? decodeURIComponent(m[2]) : null;
        }
        function setCookie(name, value, days) {
            var d = new Date();
            d.setTime(d.getTime() + days * 24 * 60 * 60 * 1000);
            document.cookie = name + '=' + encodeURIComponent(value) + ';expires=' + d.toUTCString() + ';path=/';
        }
        function getIds(cookieName) {
            var raw = getCookie(cookieName);
            try { return raw ? JSON.parse(raw) : []; }
            catch (e) { console.warn('[viewed] Ошибка парсинга куки', cookieName + ':', raw); return []; }
        }
        function saveIds(cookieName, ids) { setCookie(cookieName, JSON.stringify(ids), 30); }

        function getViewedIds() { return getIds('viewedIds'); }
        function saveViewedIds(ids) { saveIds('viewedIds', ids); }
        function getInProgressIds() { return getIds('inProgressIds'); }
        function saveInProgressIds(ids) { saveIds('inProgressIds', ids); }
        function getRecurringIds() { return getIds('recurringIds'); }
        function saveRecurringIds(ids) { saveIds('recurringIds', ids); }

        function normalizeId(id) {
            return String(id == null ? '' : id).trim().replace(/\s+/g, ' ');
        }
        function isViewed(rowId) { return getViewedIds().indexOf(normalizeId(rowId)) !== -1; }
        function isInProgress(rowId) { return getInProgressIds().indexOf(normalizeId(rowId)) !== -1; }
        function isRecurring(rowId) { return getRecurringIds().indexOf(normalizeId(rowId)) !== -1; }

        function findRowById(rowId) {
            var id = normalizeId(rowId);
            var $row = $('table.table tr[data-key="' + id + '"]');
            if ($row.length) return $row;
            return $('table.table tr').filter(function () {
                return normalizeId($(this).find('td').first().text()) === id;
            });
        }

        function dumpRow($row) {
            if (!$row || !$row.length) return 'строка не найдена';
            var attrs = {};
            if ($row[0] && $row[0].attributes) {
                for (var i = 0; i < $row[0].attributes.length; i++) {
                    var a = $row[0].attributes[i];
                    if (a.name.indexOf('data-') === 0) attrs[a.name] = a.value;
                }
            }
            return {
                classes: $row.attr('class') || '(нет)',
                'data-key': $row.attr('data-key') || '(нет)',
                firstTdText: normalizeId($row.find('td').first().text()),
                dataAttrs: attrs,
                isViewedTicket: $row.hasClass('viewed-ticket'),
                isInProgressTicket: $row.hasClass('in-progress-ticket'),
                isRecurringTicket: $row.hasClass('recurring-ticket'),
                isNewMessage: $row.hasClass('newMessage'),
                isNotActive: $row.hasClass('notActive')
            };
        }

        /* ========== Удаление/добавление статусов ========== */
        function removeIdFromViewed(rowId, reason) {
            var id = normalizeId(rowId);
            if (!id) return false;
            var ids = getViewedIds();
            var idx = ids.indexOf(id);
            if (idx === -1) {
                console.log('[viewed] removeIdFromViewed: ID', id, 'не найден (', reason, ')');
                return false;
            }
            ids.splice(idx, 1);
            saveViewedIds(ids);
            findRowById(id).removeClass('viewed-ticket');
            console.log('[viewed] ✅ ID', id, 'удалён из viewedIds. Причина:', reason);
            return true;
        }

        function addIdToViewed(rowId, reason) {
            var id = normalizeId(rowId);
            if (!id) return false;
            var ids = getViewedIds();
            if (ids.indexOf(id) !== -1) {
                console.log('[viewed] ID', id, 'уже в viewedIds');
                return false;
            }
            ids.push(id);
            saveViewedIds(ids);
            findRowById(id).addClass('viewed-ticket');
            console.log('[viewed] ✅ ID', id, 'добавлен в viewedIds. Причина:', reason);
            return true;
        }

        function addIdToInProgress(rowId, reason) {
            var id = normalizeId(rowId);
            if (!id) return false;
            var ids = getInProgressIds();
            if (ids.indexOf(id) !== -1) {
                console.log('[viewed] ID', id, 'уже в inProgressIds');
                return false;
            }
            ids.push(id);
            saveInProgressIds(ids);
            findRowById(id).addClass('in-progress-ticket');
            console.log('[viewed] ✅ ID', id, 'добавлен в inProgressIds. Причина:', reason);
            return true;
        }

        function removeIdFromInProgress(rowId, reason) {
            var id = normalizeId(rowId);
            if (!id) return false;
            var ids = getInProgressIds();
            var idx = ids.indexOf(id);
            if (idx === -1) {
                console.log('[viewed] ID', id, 'не найден в inProgressIds (', reason, ')');
                return false;
            }
            ids.splice(idx, 1);
            saveInProgressIds(ids);
            findRowById(id).removeClass('in-progress-ticket');
            console.log('[viewed] ✅ ID', id, 'удалён из inProgressIds. Причина:', reason);
            return true;
        }

        function addIdToRecurring(rowId, reason) {
            var id = normalizeId(rowId);
            if (!id) return false;
            var ids = getRecurringIds();
            if (ids.indexOf(id) !== -1) {
                console.log('[viewed] ID', id, 'уже в recurringIds');
                return false;
            }
            ids.push(id);
            saveRecurringIds(ids);
            findRowById(id).addClass('recurring-ticket');
            console.log('[viewed] ✅ ID', id, 'добавлен в recurringIds. Причина:', reason);
            return true;
        }

        function removeIdFromRecurring(rowId, reason) {
            var id = normalizeId(rowId);
            if (!id) return false;
            var ids = getRecurringIds();
            var idx = ids.indexOf(id);
            if (idx === -1) {
                console.log('[viewed] ID', id, 'не найден в recurringIds (', reason, ')');
                return false;
            }
            ids.splice(idx, 1);
            saveRecurringIds(ids);
            findRowById(id).removeClass('recurring-ticket');
            console.log('[viewed] ✅ ID', id, 'удалён из recurringIds. Причина:', reason);
            return true;
        }

        /* ========== Очистка ID из всех кук (тикет закрыт) ========== */
        function removeIdFromAllCookies(rowId, reason) {
            var id = normalizeId(rowId);
            if (!id) return [];
            var removed = [];
            if (removeIdFromViewed(id, reason)) removed.push('viewedIds');
            if (removeIdFromInProgress(id, reason)) removed.push('inProgressIds');
            if (removeIdFromRecurring(id, reason)) removed.push('recurringIds');
            console.log('[viewed] 🧹 Очистка из всех кук для', id, '→ удалено из:', removed.length ? removed.join(', ') : '(нигде не было)');
            findRowById(id).removeClass('viewed-ticket in-progress-ticket recurring-ticket');
            return removed;
        }

        /* ========== YouGile: получение ключа ========== */
        function getYouGileKey() {
            var key = GM_getValue('yg_api_key', null);
            if (!key) {
                key = prompt('Введите API-ключ YouGile (он сохранится локально):');
                if (key) {
                    GM_setValue('yg_api_key', key.trim());
                    key = key.trim();
                }
            }
            return key;
        }

        /* ========== YouGile: проверка, создавалась ли задача (TTL = минуты) ========== */
        function getCreatedInfo(rowId) {
            var createdId = GM_getValue('yg_created_' + rowId, '');
            var createdAt = parseInt(GM_getValue('yg_created_at_' + rowId, '0'), 10) || 0;
            if (!createdId) return null;
            return { id: createdId, at: createdAt };
        }

        function wasYouGileTaskCreated(rowId) {
            var info = getCreatedInfo(rowId);
            if (!info) return false;
            if (!YG_CREATED_TTL_MINUTES || YG_CREATED_TTL_MINUTES <= 0) return true;
            var ageMs = Date.now() - info.at;
            var ttlMs = YG_CREATED_TTL_MINUTES * 60 * 1000;
            if (ageMs > ttlMs) {
                console.log('[yougile] задача для', rowId, 'создана', Math.round(ageMs / 60000), 'мин назад — TTL истёк, можно создать заново');
                return false;
            }
            return true;
        }

        function markYouGileTaskCreated(rowId, taskId) {
            GM_setValue('yg_created_' + rowId, taskId);
            GM_setValue('yg_created_at_' + rowId, String(Date.now()));
        }

        function wasYouGileTaskCompleted(rowId) {
            return GM_getValue('yg_completed_' + rowId, '') === '1';
        }

        /* ========== YouGile: определение A/B-теста ========== */
        function isExperimentTitle(title) {
            if (!title) return false;
            var patterns = [
                /a\s*\/\s*b/i,
                /а\s*\/\s*б/i,
                /a\s*\/\s*b\s*\/\s*c/i,
                /а\s*\/\s*б\s*\/\s*в/i,
                /эксперимент/i
            ];
            for (var i = 0; i < patterns.length; i++) {
                if (patterns[i].test(title)) return true;
            }
            return false;
        }

        /* ========== YouGile: получение данных из модалки (без мусора Select2) ========== */
        function getModalData() {
            var $m = $('#ticketModal');
            var ticketId = '';
            var projectName = '';
            var ticketTitle = '';

            $m.find('tr').each(function () {
                var $tr = $(this);
                var $th = $tr.find('th').first();
                if (!$th.length) return;
                var label = $th.text().trim().toLowerCase();
                var $td = $tr.find('td').first();

                if (label === 'id' && !ticketId) {
                    ticketId = $td.length ? $td.text().trim() : '';
                    if (!ticketId) {
                        ticketId = $tr.text().replace(/^\s*ID\s*/i, '').trim();
                    }
                }

                if (label === 'проект' && !projectName) {
                    var $select = $td.find('select').first();
                    if (!$select.length) $select = $('#ticket-edit-project_id');
                    if ($select.length) {
                        var val = $select.val();
                        if (val) {
                            var $opt = $select.find('option:selected');
                            projectName = $opt.length ? $opt.text().trim() : '';
                        }
                    }
                    if (!projectName && $td.length) {
                        var $clone = $td.clone();
                        $clone.find('.select2-container, .select2-selection, .select2-selection__rendered, .select2-dropdown, .select2-search, .select2-results, button, .btn').remove();
                        projectName = $clone.text().trim();
                    }
                    if (!projectName) {
                        var $cloneTr = $tr.clone();
                        $cloneTr.find('.select2-container, .select2-selection, .select2-selection__rendered, .select2-dropdown, .select2-search, .select2-results, button, .btn').remove();
                        projectName = $cloneTr.text().replace(/^\s*Проект\s*/i, '').trim();
                    }
                    if (projectName) {
                        projectName = projectName
                            .replace(/Выберите проект\s*\.*\s*/gi, '')
                            .replace(/×/g, '')
                            .replace(/\s+/g, ' ')
                            .trim();
                    }
                }
            });

            var $h2 = $m.find('h2').filter(function () {
                return $(this).text().indexOf('Тикет') !== -1;
            }).first();
            if ($h2.length) {
                var raw = $h2.text().trim();
                ticketTitle = raw.replace(/^Тикет\s*[№#:]?\s*/i, '').trim();
            }

            if (!ticketTitle) {
                var $subject = $m.find('.ticketSubject').first();
                if ($subject.length) ticketTitle = $subject.text().trim();
            }
            if (!ticketTitle) {
                ticketTitle = $m.find('.modal-title, .modal-header h4').first().text().trim();
            }

            return { ticketId: ticketId, projectName: projectName, ticketTitle: ticketTitle };
        }

        /* ========== YouGile: создание задачи ========== */
        var ygCreating = {};

        function createYouGileTask(rowId, reason) {
            if (ygCreating[rowId]) {
                console.log('[yougile] создание для', rowId, 'уже в процессе');
                return;
            }

            if (wasYouGileTaskCreated(rowId)) {
                var info = getCreatedInfo(rowId);
                var ageSec = info.at ? Math.round((Date.now() - info.at) / 1000) : '?';
                console.log('[yougile] ⏭ задача для', rowId, 'создана', ageSec, 'сек назад (id:', info.id + ') — пропуск (защита от быстрых повторных нажатий)');
                return;
            }

            var key = getYouGileKey();
            if (!key) {
                console.warn('[yougile] нет API-ключа — создание задачи отменено');
                return;
            }

            var data = getModalData();
            if (!data.ticketTitle && !data.ticketId) {
                console.warn('[yougile] не удалось получить данные тикета из модалки');
                return;
            }

            var parts = [];
            if (data.ticketId) parts.push(data.ticketId);
            if (data.projectName) parts.push(data.projectName);
            if (data.ticketTitle) parts.push(data.ticketTitle);
            var title = parts.join(' ');
            if (!title) title = 'Тикет ' + rowId;

            title = title
                .replace(/Выберите проект\s*\.*\s*/gi, '')
                .replace(/×/g, '')
                .replace(/<[^>]*>/g, '')
                .replace(/\s+/g, ' ')
                .trim();

            var isExp = isExperimentTitle(data.ticketTitle) || isExperimentTitle(data.projectName);
            var columnId = isExp ? YG_COLUMN_EXP : YG_COLUMN_NEW;

            var today = new Date();
            today.setHours(23, 59, 59, 999);

            var body = {
                title: title,
                columnId: columnId,
                deadline: {
                    deadline: today.getTime(),
                    withTime: false
                }
            };
            if (YG_ASSIGNED_ID) body.assigned = [YG_ASSIGNED_ID];

            console.group('[yougile] ▶ СОЗДАНИЕ ЗАДАЧИ');
            console.log('rowId:', rowId, '| reason:', reason);
            console.log('данные тикета:', data);
            console.log('название задачи:', title);
            console.log('A/B-тест?', isExp, '→ колонка:', isExp ? 'Эксперименты' : 'Новые');
            console.log('assigned:', body.assigned || '(не задан)');
            console.log('body:', body);
            console.groupEnd();

            ygCreating[rowId] = true;

            fetch(YG_API + '/tasks', {
                method: 'POST',
                headers: {
                    'Authorization': 'Bearer ' + key,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify(body)
            })
            .then(function (r) {
                return r.text().then(function (txt) {
                    var json = null;
                    try { json = JSON.parse(txt); } catch (e) {}
                    if (!r.ok) throw new Error('HTTP ' + r.status + ': ' + txt);
                    return json;
                });
            })
            .then(function (res) {
                console.log('[yougile] ✅ Задача создана:', res);
                if (res && res.id) markYouGileTaskCreated(rowId, res.id);
                delete ygCreating[rowId];
            })
            .catch(function (err) {
                console.error('[yougile] ❌ Ошибка создания задачи:', err);
                delete ygCreating[rowId];
            });
        }

        /* ========== YouGile: завершение задачи (completed: true) ========== */
        function completeYouGileTask(rowId, reason) {
            var info = getCreatedInfo(rowId);
            if (!info || !info.id) {
                console.log('[yougile] complete: задача для', rowId, 'не создавалась — пропуск');
                return;
            }

            if (wasYouGileTaskCompleted(rowId)) {
                console.log('[yougile] complete: задача для', rowId, 'уже завершалась — пропуск');
                return;
            }

            var key = getYouGileKey();
            if (!key) {
                console.warn('[yougile] complete: нет API-ключа — завершение отменено');
                return;
            }

            console.group('[yougile] ▶ ЗАВЕРШЕНИЕ ЗАДАЧИ');
            console.log('rowId:', rowId, '| taskId:', info.id, '| reason:', reason);
            console.log('→ completed: true');
            console.groupEnd();

            fetch(YG_API + '/tasks/' + info.id, {
                method: 'PUT',
                headers: {
                    'Authorization': 'Bearer ' + key,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ completed: true })
            })
            .then(function (r) {
                return r.text().then(function (txt) {
                    var json = null;
                    try { json = JSON.parse(txt); } catch (e) {}
                    if (!r.ok) throw new Error('HTTP ' + r.status + ': ' + txt);
                    return json;
                });
            })
            .then(function (res) {
                console.log('[yougile] ✅ Задача завершена:', res);
                GM_setValue('yg_completed_' + rowId, '1');
                GM_setValue('yg_completed_at_' + rowId, String(Date.now()));
            })
            .catch(function (err) {
                console.error('[yougile] ❌ Ошибка завершения задачи:', err);
            });
        }

        /* ========== 0. Галочки в модалке ========== */
        function ensureCheckboxes() {
            var $closeBtn = $('#ticketModal button.close').first();
            if (!$closeBtn.length) return;

            if (!$('#ticketModal .ignore-viewed-wrap').length) {
                var $wrap1 = $(
                    '<label class="ignore-viewed-wrap" style="display:inline-flex;align-items:center;gap:6px;margin-right:10px;font-weight:normal;cursor:pointer;">' +
                        '<input type="checkbox" id="ignoreViewed" style="margin:0;">' +
                        '<span>Не отмечать как просмотренный</span>' +
                    '</label>'
                );
                $closeBtn.before($wrap1);
            }

            if (!$('#ticketModal .in-progress-wrap').length) {
                var $wrap2 = $(
                    '<label class="in-progress-wrap" style="display:inline-flex;align-items:center;gap:6px;margin-right:10px;font-weight:normal;cursor:pointer;">' +
                        '<input type="checkbox" id="inProgressMark" style="margin:0;">' +
                        '<span>В работе</span>' +
                    '</label>'
                );
                $closeBtn.before($wrap2);
            }

            if (!$('#ticketModal .recurring-wrap').length) {
                var $wrap3 = $(
                    '<label class="recurring-wrap" style="display:inline-flex;align-items:center;gap:6px;margin-right:10px;font-weight:normal;cursor:pointer;">' +
                        '<input type="checkbox" id="recurringMark" style="margin:0;">' +
                        '<span>Повторяющаяся задача</span>' +
                    '</label>'
                );
                $closeBtn.before($wrap3);
            }
        }

        /* ========== 1. Клик по строке таблицы ========== */
        $(document).on('click', 'table.table tr', function (e) {
            if (isModalOpen()) {
                console.log('[viewed] клик по строке проигнорирован: модалка #ticketModal открыта');
                return;
            }

            var $row = $(this);
            if (!$row.find('td').length) return;

            var rowId = normalizeId($row.attr('data-key') || $row.find('td').first().text());
            if (!rowId) return;

            if ($row.hasClass('notActive')) {
                console.log('[viewed] клик по закрытому тикету (notActive) — очистка и завершение');
                removeIdFromAllCookies(rowId, 'клик по закрытому тикету');
                if (!wasYouGileTaskCompleted(rowId)) {
                    completeYouGileTask(rowId, 'клик по закрытому тикету');
                }
                return;
            }

            var isNew = $row.hasClass('newMessage');
            var wasViewed = $row.hasClass('viewed-ticket');
            var wasInProgress = $row.hasClass('in-progress-ticket');
            var wasRecurring = $row.hasClass('recurring-ticket');

            currentTicketId = rowId;
            currentTicketWasViewed = wasViewed;
            currentTicketIsNew = isNew;
            modalWasProcessed = false;

            $('#ticketModal').data('sent', false).data('rowId', rowId);
            $('#ignoreViewed').prop('checked', false);
            $('#inProgressMark').prop('checked', wasInProgress);
            $('#recurringMark').prop('checked', wasRecurring);

            console.group('[viewed] ▶ КЛИК ПО СТРОКЕ');
            console.log('rowId:', rowId);
            console.log('newMessage:', isNew, '| viewed:', wasViewed, '| in-progress:', wasInProgress, '| recurring:', wasRecurring);
            console.log('currentTicketId:', currentTicketId);
            console.log('viewedIds:', getViewedIds());
            console.log('inProgressIds:', getInProgressIds());
            console.log('recurringIds:', getRecurringIds());
            console.log('дамп строки:', dumpRow($row));
            console.groupEnd();
        });

        /* ========== 1b. Клик по кнопке «глаз» (view?id=...) ========== */
        $(document).on('click', 'a[href*="/project/default/view"]', function (e) {
            var $link = $(this);
            var href = $link.attr('href') || '';
            console.log('[viewed] КЛИК ПО «ГЛАЗ» — обработчик сработал, href =', href);

            var m = href.match(/[?&]id=([^&]+)/);
            var rowId = m ? normalizeId(decodeURIComponent(m[1])) : null;

            if (!rowId) {
                console.log('[viewed] клик по «глаз»: не удалось извлечь id из href:', href);
                return;
            }

            var $row = $link.closest('tr');
            if (!$row.length) $row = findRowById(rowId);

            var isNew = $row.length ? $row.hasClass('newMessage') : false;
            var wasViewed = $row.length ? $row.hasClass('viewed-ticket') : isViewed(rowId);
            var wasInProgress = $row.length ? $row.hasClass('in-progress-ticket') : isInProgress(rowId);
            var wasRecurring = $row.length ? $row.hasClass('recurring-ticket') : isRecurring(rowId);

            currentTicketId = rowId;
            currentTicketWasViewed = wasViewed;
            currentTicketIsNew = isNew;
            modalWasProcessed = false;

            $('#ticketModal').data('sent', false).data('rowId', rowId);
            $('#ignoreViewed').prop('checked', false);
            $('#inProgressMark').prop('checked', wasInProgress);
            $('#recurringMark').prop('checked', wasRecurring);

            console.group('[viewed] ▶ КЛИК ПО «ГЛАЗ» (view?id=)');
            console.log('rowId из href:', rowId);
            console.log('newMessage:', isNew, '| viewed:', wasViewed, '| in-progress:', wasInProgress, '| recurring:', wasRecurring);
            console.log('строка найдена:', $row.length > 0);
            if ($row.length) console.log('дамп строки:', dumpRow($row));
            console.log('currentTicketId:', currentTicketId);
            console.groupEnd();

            // ★ Немедленно добавляем в viewedIds, если тикет новый и ещё не там
            if (isNew && !wasViewed) {
                addIdToViewed(rowId, 'клик по «глаз» (новый тикет, немедленно)');
            }
        });

        /* ========== 1c. Страховка: mousedown по «глаз» — сохраняем ID в sessionStorage ========== */
        $(document).on('mousedown', 'a[href*="/project/default/view"]', function () {
            var href = $(this).attr('href') || '';
            var m = href.match(/[?&]id=([^&]+)/);
            if (!m) return;
            var rowId = normalizeId(decodeURIComponent(m[1]));
            var $row = $(this).closest('tr');
            var isNew = $row.length && $row.hasClass('newMessage');
            if (isNew) {
                try { sessionStorage.setItem('viewed_pending_' + rowId, '1'); } catch (e) {}
                console.log('[viewed] mousedown по «глаз»: сохранили pending для', rowId);
            }
        });

        /* ========== 2a. Галочка «В работе» ========== */
        $(document).on('change', '#inProgressMark', function () {
            var checked = $(this).prop('checked');
            var rowId = currentTicketId || $('#ticketModal').data('rowId');
            if (!rowId) {
                console.warn('[viewed] inProgressMark: rowId не найден');
                return;
            }
            console.log('[viewed] inProgressMark →', checked, '| rowId:', rowId, '| isNew:', currentTicketIsNew);

            if (checked) {
                addIdToInProgress(rowId, 'галочка «В работе»');
                if (currentTicketIsNew) {
                    addIdToViewed(rowId, 'галочка «В работе» + новый тикет');
                }
                createYouGileTask(rowId, 'галочка «В работе»');
            } else {
                removeIdFromInProgress(rowId, 'снята галочка «В работе»');
            }
            highlightTickets();
        });

        /* ========== 2b. Галочка «Повторяющаяся задача» ========== */
        $(document).on('change', '#recurringMark', function () {
            var checked = $(this).prop('checked');
            var rowId = currentTicketId || $('#ticketModal').data('rowId');
            if (!rowId) {
                console.warn('[viewed] recurringMark: rowId не найден');
                return;
            }
            console.log('[viewed] recurringMark →', checked, '| rowId:', rowId);

            if (checked) {
                addIdToRecurring(rowId, 'галочка «Повторяющаяся задача»');
            } else {
                removeIdFromRecurring(rowId, 'снята галочка «Повторяющаяся задача»');
            }
            highlightTickets();
        });

        /* ========== 3a. Перехват отправки формы ========== */
        $(document).on('submit', '#ticketModal form', function () {
            console.log('[viewed] ▶ SUBMIT формы в модалке');
            var rowId = currentTicketId || $('#ticketModal').data('rowId');
            if (rowId) {
                removeIdFromViewed(rowId, 'submit формы');
            } else {
                console.warn('[viewed] submit: rowId не найден');
            }
        });

        /* ========== 3b. Клик по кнопке «Отправить» ========== */
        $(document).on('click', '#ticketModal button, #ticketModal input[type="submit"], #ticketModal input[type="button"], #ticketModal a', function () {
            var $btn = $(this);
            var btnText = ($btn.text() || $btn.val() || '').trim();

            console.log('[viewed] клик по кнопке в модалке:', btnText);

            if (btnText.toLowerCase().indexOf('отправить') === -1) return;

            var $m = $('#ticketModal');
            $m.data('sent', true);

            var rowId = currentTicketId;
            var source = 'currentTicketId';
            if (rowId === undefined || rowId === null || rowId === '') {
                rowId = $m.data('rowId');
                source = 'data("rowId")';
            }

            console.group('[viewed] ▶ ОТПРАВКА');
            console.log('rowId:', rowId, '(источник:', source + ')');
            console.log('currentTicketIsNew:', currentTicketIsNew);
            console.log('был viewed:', currentTicketWasViewed, '| был in-progress:', isInProgress(rowId), '| был recurring:', isRecurring(rowId));

            if (rowId === undefined || rowId === null || rowId === '') {
                console.warn('rowId не найден — ID не будет удалён');
                console.groupEnd();
                return;
            }

            removeIdFromViewed(rowId, 'кнопка «Отправить»');

            console.log('viewedIds после отправки:', getViewedIds());
            console.log('inProgressIds после отправки (не тронуты):', getInProgressIds());
            console.log('recurringIds после отправки (не тронуты):', getRecurringIds());
            console.groupEnd();
        });

        /* ========== 4. Обработчик закрытия модалки ========== */
        function processModalClose(source) {
            if (modalWasProcessed) {
                console.log('[viewed] ▶ ЗАКРЫТИЕ (' + source + ') — уже обработано, пропуск');
                return;
            }

            var rowId = currentTicketId;
            if (rowId === undefined || rowId === null || rowId === '') {
                rowId = $('#ticketModal').data('rowId');
            }
            if (rowId === undefined || rowId === null || rowId === '') {
                console.log('[viewed] ▶ ЗАКРЫТИЕ (' + source + ') — rowId не найден, пропуск');
                return;
            }

            rowId = normalizeId(rowId);
            var sent = $('#ticketModal').data('sent');
            var ignore = $('#ignoreViewed').prop('checked');
            var inProgress = $('#inProgressMark').prop('checked');
            var recurring = $('#recurringMark').prop('checked');

            console.group('[viewed] ▶ ЗАКРЫТИЕ (' + source + ')');
            console.log('sent:', sent, '| rowId:', rowId, '| ignore:', ignore, '| inProgress:', inProgress, '| recurring:', recurring);
            console.log('currentTicketIsNew:', currentTicketIsNew);

            var $row = findRowById(rowId);
            if ($row.length && $row.hasClass('notActive')) {
                console.log('[viewed] тикет', rowId, 'закрыт (notActive) → очистка всех кук + завершение задачи');
                removeIdFromAllCookies(rowId, 'закрытие тикета (notActive)');
                if (!wasYouGileTaskCompleted(rowId)) {
                    completeYouGileTask(rowId, 'закрытие тикета (notActive)');
                }
                modalWasProcessed = true;
                highlightTickets();
                console.groupEnd();
                return;
            }

            if (ignore) {
                if (currentTicketWasViewed) {
                    console.log('[viewed] «Не отмечать»: тикет уже был в viewedIds — оставляем');
                } else {
                    console.log('[viewed] «Не отмечать»: тикет не был в viewedIds — ничего не делаем');
                }
                console.log('viewedIds и inProgressIds не тронуты (удаление только при отправке или вручную)');
            } else if (sent === true) {
                removeIdFromViewed(rowId, 'ответили');
                console.log('inProgressIds и recurringIds не тронуты (снимаются только вручную)');
            } else {
                if (recurring) {
                    addIdToRecurring(rowId, 'закрытие с «Повторяющаяся»');
                }
                if (inProgress) {
                    addIdToInProgress(rowId, 'закрытие с «В работе»');
                    if (currentTicketIsNew) {
                        addIdToViewed(rowId, 'закрытие с «В работе» + новый тикет');
                    }
                } else if (!recurring && currentTicketIsNew) {
                    addIdToViewed(rowId, 'не ответили + новый тикет');
                } else if (!recurring && !currentTicketIsNew) {
                    console.log('⏭ Не новый тикет → в viewedIds не добавляем');
                }
            }

            console.log('viewedIds после закрытия:', getViewedIds());
            console.log('inProgressIds после закрытия:', getInProgressIds());
            console.log('recurringIds после закрытия:', getRecurringIds());
            console.groupEnd();

            modalWasProcessed = true;
            highlightTickets();
        }

        $(document).on('click', '#ticketModal button.close, #ticketModal .close, #ticketModal [data-dismiss="modal"]', function () {
            console.log('[viewed] клик по крестику модалки');
            processModalClose('крестик');
        });

        $(document).on('hidden.bs.modal', '#ticketModal', function () {
            processModalClose('hidden.bs.modal');
        });

        var modalObserver = new MutationObserver(function (mutations) {
            mutations.forEach(function (m) {
                if (m.target && m.target.id === 'ticketModal') {
                    var $m = $(m.target);
                    if (!$m.is(':visible')) {
                        processModalClose('MutationObserver (скрылась)');
                    }
                }
            });
        });

        function startModalObserver() {
            var modalEl = document.getElementById('ticketModal');
            if (modalEl) {
                modalObserver.observe(modalEl, { attributes: true, attributeFilter: ['style', 'class'] });
                console.log('[viewed] MutationObserver на #ticketModal запущен');
            } else {
                setTimeout(startModalObserver, 1000);
            }
        }
        startModalObserver();

        /* ========== 5. Подсветка + обработка notActive ========== */
        function highlightTickets() {
            var viewedIds = getViewedIds();
            var inProgressIds = getInProgressIds();
            var recurringIds = getRecurringIds();

            $('table.table tr[data-key]').each(function () {
                var $row = $(this);
                var key = normalizeId($row.data('key') || $row.find('td').first().text());

                if ($row.hasClass('notActive')) {
                    if (viewedIds.indexOf(key) !== -1 || inProgressIds.indexOf(key) !== -1 || recurringIds.indexOf(key) !== -1) {
                        removeIdFromAllCookies(key, 'тикет закрыт (notActive)');
                        if (!wasYouGileTaskCompleted(key)) {
                            completeYouGileTask(key, 'тикет закрыт (notActive)');
                        }
                    }
                    $row.removeClass('viewed-ticket in-progress-ticket recurring-ticket');
                    return;
                }

                if (viewedIds.indexOf(key) !== -1) {
                    $row.addClass('viewed-ticket').removeClass('in-progress-ticket recurring-ticket');
                } else if (recurringIds.indexOf(key) !== -1) {
                    $row.addClass('recurring-ticket').removeClass('viewed-ticket in-progress-ticket');
                } else if (inProgressIds.indexOf(key) !== -1) {
                    $row.addClass('in-progress-ticket').removeClass('viewed-ticket recurring-ticket');
                } else {
                    $row.removeClass('viewed-ticket in-progress-ticket recurring-ticket');
                }
            });
        }

        /* ========== 6. CSS ========== */
        $('<style>').text(
            'table.table tr.in-progress-ticket > td { background-color: #cce5ff !important; }' +
            'table.table tr.in-progress-ticket:hover > td { background-color: #99caff !important; }' +
            'table.table tr.recurring-ticket > td { background-color: #e2d9f3 !important; }' +
            'table.table tr.recurring-ticket:hover > td { background-color: #d0c4e8 !important; }' +
            'table.table tr.viewed-ticket > td { background-color: #fff3cd !important; }' +
            'table.table tr.viewed-ticket:hover > td { background-color: #ffe69c !important; }' +
            '.ignore-viewed-wrap, .in-progress-wrap, .recurring-wrap { user-select: none; }'
        ).appendTo('head');

        /* ========== 7. Инициализация ========== */
        $(function () {
            // ★ Добавляем pending из sessionStorage (клик по «глаз» перед переходом)
            try {
                for (var i = 0; i < sessionStorage.length; i++) {
                    var key = sessionStorage.key(i);
                    if (key && key.indexOf('viewed_pending_') === 0) {
                        var pendingId = key.replace('viewed_pending_', '');
                        if (pendingId) {
                            addIdToViewed(pendingId, 'pending из sessionStorage (клик по «глаз»)');
                            sessionStorage.removeItem(key);
                        }
                    }
                }
            } catch (e) {}

            ensureCheckboxes();
            highlightTickets();
            setInterval(ensureCheckboxes, 1000);
            $(document).on('pjax:end', function () { ensureCheckboxes(); highlightTickets(); });
            $(document).ajaxComplete(function () { ensureCheckboxes(); highlightTickets(); });
            var observer = new MutationObserver(function () { ensureCheckboxes(); highlightTickets(); });
            observer.observe(document.body, { childList: true, subtree: true });
        });

        /* ========== 8. Отладка ========== */
        window.viewedDebug = {
            viewed: function () { return getViewedIds(); },
            inProgress: function () { return getInProgressIds(); },
            recurring: function () { return getRecurringIds(); },
            has: function (id) { return { viewed: isViewed(id), inProgress: isInProgress(id), recurring: isRecurring(id) }; },
            clear: function () { saveViewedIds([]); saveInProgressIds([]); saveRecurringIds([]); return []; },
            rawViewed: function () { return getCookie('viewedIds'); },
            rawInProgress: function () { return getCookie('inProgressIds'); },
            rawRecurring: function () { return getCookie('recurringIds'); },
            current: function () { return { id: currentTicketId, wasViewed: currentTicketWasViewed, isNew: currentTicketIsNew, processed: modalWasProcessed }; },
            isModalOpen: function () { return isModalOpen(); },
            removeViewed: function (id) { return removeIdFromViewed(id, 'вручную'); },
            removeInProgress: function (id) { return removeIdFromInProgress(id, 'вручную'); },
            removeRecurring: function (id) { return removeIdFromRecurring(id, 'вручную'); },
            addViewed: function (id) { return addIdToViewed(id, 'вручную'); },
            addInProgress: function (id) { return addIdToInProgress(id, 'вручную'); },
            addRecurring: function (id) { return addIdToRecurring(id, 'вручную'); },
            findRow: function (id) { return findRowById(id); },
            dump: function () {
                console.group('[viewed] D U M P');
                console.log('viewedIds:', getViewedIds());
                console.log('inProgressIds:', getInProgressIds());
                console.log('recurringIds:', getRecurringIds());
                console.log('currentTicketId:', currentTicketId);
                console.log('currentTicketIsNew:', currentTicketIsNew);
                console.log('modalWasProcessed:', modalWasProcessed);
                console.log('модалка открыта:', isModalOpen());
                var rows = [];
                $('table.table tr[data-key]').each(function () { rows.push(dumpRow($(this))); });
                console.table(rows);
                console.groupEnd();
            },
            why: function (id) {
                var norm = normalizeId(id);
                console.group('[viewed] WHY ' + norm);
                console.log('1. viewedIds:', isViewed(norm));
                console.log('2. inProgressIds:', isInProgress(norm));
                console.log('3. recurringIds:', isRecurring(norm));
                var $row = findRowById(norm);
                console.log('4. Строка найдена?', $row.length > 0);
                if ($row.length) {
                    console.log('   классы:', $row.attr('class'));
                    console.log('   newMessage?', $row.hasClass('newMessage'));
                    console.log('   notActive?', $row.hasClass('notActive'));
                }
                console.log('5. currentTicketId:', currentTicketId, '| совпадает?', currentTicketId === norm);
                console.log('6. modalWasProcessed:', modalWasProcessed);
                console.groupEnd();
            },
            yougileKey: function () {
                var k = GM_getValue('yg_api_key', null);
                return k ? k.slice(0, 8) + '…' + k.slice(-4) : '(не задан)';
            },
            setYouGileKey: function () {
                GM_setValue('yg_api_key', '');
                return getYouGileKey();
            },
            testYouGile: function () { return getModalData(); },
            setAssignee: function (id) {
                GM_setValue('yg_user_id', id);
                YG_ASSIGNED_ID = id;
                return id;
            },
            resetCreated: function (rowId) {
                var id = rowId || currentTicketId;
                if (!id) return 'rowId не задан';
                GM_setValue('yg_created_' + id, '');
                GM_setValue('yg_created_at_' + id, '');
                return 'сброшено для ' + id;
            },
            createdInfo: function (rowId) {
                var id = rowId || currentTicketId;
                if (!id) return 'rowId не задан';
                var info = getCreatedInfo(id);
                if (!info) return { created: false };
                return {
                    created: true,
                    taskId: info.id,
                    at: new Date(info.at).toLocaleString(),
                    ageSeconds: Math.round((Date.now() - info.at) / 1000),
                    willSkip: wasYouGileTaskCreated(id)
                };
            },
            setCreatedTTL: function (minutes) {
                YG_CREATED_TTL_MINUTES = Number(minutes) || 0;
                return 'YG_CREATED_TTL_MINUTES = ' + YG_CREATED_TTL_MINUTES;
            },
            testCreate: function (rowId) {
                createYouGileTask(rowId || currentTicketId || 'test', 'ручной тест');
            },
            completeTask: function (rowId) {
                var id = rowId || currentTicketId;
                completeYouGileTask(id, 'вручную через отладку');
                return 'завершение запрошено для ' + id;
            },
            completedInfo: function (rowId) {
                var id = rowId || currentTicketId;
                return {
                    completed: wasYouGileTaskCompleted(id),
                    at: GM_getValue('yg_completed_at_' + id, '') ? new Date(parseInt(GM_getValue('yg_completed_at_' + id), 10)).toLocaleString() : null
                };
            },
            resetCompleted: function (rowId) {
                var id = rowId || currentTicketId;
                GM_setValue('yg_completed_' + id, '');
                GM_setValue('yg_completed_at_' + id, '');
                return 'сброшено completed для ' + id;
            },
            removeAll: function (rowId) {
                var id = rowId || currentTicketId;
                return removeIdFromAllCookies(id, 'вручную через отладку');
            }
        };

        console.log('[viewed] Скрипт v4.3 (notActive → очистка кук + завершение YouGile, «глаз» → viewedIds + sessionStorage pending, TTL = ' + YG_CREATED_TTL_MINUTES + ' мин) инициализирован.');
    });
})();
