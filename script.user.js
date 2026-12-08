// ==UserScript==
// @name         LK Intelsib — подсветка просмотренных, «в работе» и повторяющихся тикетов
// @namespace    https://lk.intelsib.ru/
// @version      2.8
// @updateURL    https://raw.githubusercontent.com/elizavetamurzakova-dev/intelsib_ticket/main/script.user.js
// @downloadURL  https://raw.githubusercontent.com/elizavetamurzakova-dev/intelsib_ticket/main/script.user.js
// @description  Подсвечивает тикеты: жёлтый — просмотрен; голубой — «в работе»; фиолетовый — повторяющаяся задача.
// @author       you
// @match        https://lk.intelsib.ru/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(function () {
    'use strict';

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
                isNewMessage: $row.hasClass('newMessage')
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
                // ★ удаляем только viewed. inProgress и recurring НЕ трогаем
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

            // ★ удаляем только viewed. inProgress и recurring НЕ трогаем
            removeIdFromViewed(rowId, 'кнопка «Отправить»');
            // ★ галочки inProgressMark и recurringMark НЕ сбрасываем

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

            if (ignore) {
                // «Не отмечать» снимает viewed и in-progress, но НЕ трогает recurring
                removeIdFromViewed(rowId, 'закрытие с «Не отмечать»');
                removeIdFromInProgress(rowId, 'закрытие с «Не отмечать»');
                console.log('recurringIds не тронуты (повторяемость — отдельный статус)');
            } else if (sent === true) {
                // ответили → убираем только viewed, inProgress и recurring остаются
                removeIdFromViewed(rowId, 'ответили');
                // ★ inProgress и recurring НЕ трогаем — пользователь сам снимет галочки
                console.log('inProgressIds и recurringIds не тронуты (снимаются только вручную)');
            } else {
                // не ответили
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

        /* ========== 5. Подсветка (приоритет: viewed > recurring > in-progress) ========== */
        function highlightTickets() {
            var viewedIds = getViewedIds();
            var inProgressIds = getInProgressIds();
            var recurringIds = getRecurringIds();

            $('table.table.table-striped.table-bordered.table-hover tr[data-key]').each(function () {
                var $row = $(this);
                var key = normalizeId($row.data('key') || $row.find('td').first().text());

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

        /* ========== 6. CSS (порядок: in-progress → recurring → viewed) ========== */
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
                }
                console.log('5. currentTicketId:', currentTicketId, '| совпадает?', currentTicketId === norm);
                console.log('6. modalWasProcessed:', modalWasProcessed);
                console.groupEnd();
            }
        };

        console.log('[viewed] Скрипт v2.8 инициализирован. Отладка: viewedDebug.dump()');
    });
})();
