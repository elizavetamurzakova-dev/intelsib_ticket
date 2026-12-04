// ==UserScript==
// @name         LK Intelsib — подсветка просмотренных тикетов
// @namespace    https://lk.intelsib.ru/
// @version      2.0
// @updateURL    https://raw.githubusercontent.com/elizavetamurzakova-dev/intelsib_ticket/main/script.user.js
// @downloadURL  https://raw.githubusercontent.com/elizavetamurzakova-dev/intelsib_ticket/main/script.user.js
// @description  Подсвечивает новые тикеты, которые открывали, но не отвечали. Куки viewedIds.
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
        var currentTicketIsNew = false; // ★ новый флаг: тикет был newMessage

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
        function getViewedIds() {
            var raw = getCookie('viewedIds');
            try { return raw ? JSON.parse(raw) : []; }
            catch (e) { console.warn('[viewed] Ошибка парсинга куки:', raw); return []; }
        }
        function saveViewedIds(ids) { setCookie('viewedIds', JSON.stringify(ids), 30); }

        function normalizeId(id) {
            return String(id == null ? '' : id).trim().replace(/\s+/g, ' ');
        }
        function isViewed(rowId) {
            return getViewedIds().indexOf(normalizeId(rowId)) !== -1;
        }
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
                isNewMessage: $row.hasClass('newMessage')
            };
        }

        /* ========== Удаление ID из куки (централизованно) ========== */
        function removeIdFromViewed(rowId, reason) {
            var id = normalizeId(rowId);
            if (!id) { console.warn('[viewed] removeIdFromViewed: пустой ID'); return false; }
            var ids = getViewedIds();
            var idx = ids.indexOf(id);
            if (idx === -1) {
                console.log('[viewed] removeIdFromViewed: ID', id, 'не найден в viewedIds (', reason, ')');
                return false;
            }
            ids.splice(idx, 1);
            saveViewedIds(ids);
            findRowById(id).removeClass('viewed-ticket');
            console.log('[viewed] ✅ ID', id, 'удалён из viewedIds. Причина:', reason);
            return true;
        }

        /* ========== 0. Галочка в модалке ========== */
        function ensureCheckbox() {
            var $closeBtn = $('#ticketModal button.close').first();
            if (!$closeBtn.length) return;
            if ($('#ticketModal .ignore-viewed-wrap').length) return;
            var $wrap = $(
                '<label class="ignore-viewed-wrap" style="display:inline-flex;align-items:center;gap:6px;margin-right:10px;font-weight:normal;cursor:pointer;">' +
                    '<input type="checkbox" id="ignoreViewed" style="margin:0;">' +
                    '<span>Не отмечать как просмотренный</span>' +
                '</label>'
            );
            $closeBtn.before($wrap);
        }

        /* ========== 1. Клик по строке таблицы ========== */
        $(document).on('click', 'table.table tr', function (e) {
            var $row = $(this);
            if (!$row.find('td').length) return; // пропускаем заголовки и пустые строки

            var rowId = normalizeId($row.attr('data-key') || $row.find('td').first().text());
            if (!rowId) {
                console.log('[viewed] клик по строке, но rowId пустой — пропуск');
                return;
            }

            var isNew = $row.hasClass('newMessage');       // ★ новый ли тикет
            var wasViewed = $row.hasClass('viewed-ticket');

            currentTicketId = rowId;
            currentTicketWasViewed = wasViewed;
            currentTicketIsNew = isNew;                    // ★ сохраняем флаг

            $('#ticketModal').data('sent', false).data('rowId', rowId);
            $('#ignoreViewed').prop('checked', false);

            console.group('[viewed] ▶ КЛИК ПО СТРОКЕ');
            console.log('rowId:', rowId);
            console.log('класс newMessage:', isNew);
            console.log('был подсвечен (viewed-ticket):', wasViewed);
            console.log('currentTicketId:', currentTicketId);
            console.log('currentTicketIsNew:', currentTicketIsNew);
            console.log('есть в viewedIds:', isViewed(rowId));
            console.log('viewedIds сейчас:', getViewedIds());
            console.log('дамп строки:', dumpRow($row));
            console.log('клик был по:', e.target.tagName, e.target.className || '(без класса)');
            console.groupEnd();
        });

        /* ========== 2a. Перехват отправки формы в модалке ========== */
        $(document).on('submit', '#ticketModal form', function () {
            console.log('[viewed] ▶ SUBMIT формы в модалке');
            var rowId = currentTicketId || $('#ticketModal').data('rowId');
            if (rowId) {
                removeIdFromViewed(rowId, 'submit формы');
            } else {
                console.warn('[viewed] submit: rowId не найден');
            }
        });

        /* ========== 2b. Клик по кнопке в модалке ========== */
        $(document).on('click', '#ticketModal button, #ticketModal input[type="submit"], #ticketModal input[type="button"], #ticketModal a', function () {
            var $btn = $(this);
            var btnText = ($btn.text() || $btn.val() || '').trim();
            var tag = $btn.prop('tagName');
            var cls = $btn.attr('class') || '(нет)';

            console.log('[viewed] клик по кнопке в модалке:', { text: btnText, tag: tag, class: cls, type: $btn.attr('type') });

            if (btnText.toLowerCase().indexOf('отправить') === -1) {
                console.log('[viewed] это не «Отправить» — пропуск (но submit формы всё равно поймается)');
                return;
            }

            var $m = $('#ticketModal');
            $m.data('sent', true);

            var rowId = currentTicketId;
            var source = 'currentTicketId';
            if (rowId === undefined || rowId === null || rowId === '') {
                rowId = $m.data('rowId');
                source = 'data("rowId")';
            }

            console.group('[viewed] ▶ ОТПРАВКА (по кнопке)');
            console.log('rowId:', rowId, '(источник:', source + ')');
            console.log('currentTicketId:', currentTicketId);
            console.log('currentTicketIsNew:', currentTicketIsNew);
            console.log('data("rowId"):', $m.data('rowId'));
            console.log('открытый тикет был подсвечен:', currentTicketWasViewed);

            if (rowId === undefined || rowId === null || rowId === '') {
                console.warn('rowId не найден — ID не будет удалён');
                console.groupEnd();
                return;
            }

            var removed = removeIdFromViewed(rowId, 'кнопка «Отправить»');
            if (!removed) {
                console.log('[viewed] ID не был в viewedIds — возможно, уже удалён через submit');
            }
            console.log('куки после отправки:', getCookie('viewedIds'));
            console.groupEnd();
        });

        /* ========== 3. Закрытие ========== */
        $(document).on('click', '#ticketModal button.close', function () {
            var $m = $('#ticketModal');
            var sent = $m.data('sent');
            var rowId = currentTicketId;
            var source = 'currentTicketId';
            if (rowId === undefined || rowId === null || rowId === '') {
                rowId = $m.data('rowId');
                source = 'data("rowId")';
            }

            if (rowId === undefined || rowId === null || rowId === '') {
                console.log('[viewed] ▶ ЗАКРЫТИЕ — rowId не найден, пропуск');
                return;
            }

            rowId = normalizeId(rowId);
            var ignore = $('#ignoreViewed').prop('checked');
            var ids = getViewedIds();
            var idx = ids.indexOf(rowId);

            console.group('[viewed] ▶ ЗАКРЫТИЕ');
            console.log('sent:', sent, '| rowId:', rowId, '(источник:', source + ')', '| ignore:', ignore);
            console.log('currentTicketIsNew:', currentTicketIsNew);
            console.log('открытый тикет был подсвечен:', currentTicketWasViewed);
            console.log('был в viewedIds:', idx !== -1);
            console.log('viewedIds до закрытия:', ids);

            if (ignore) {
                if (idx !== -1) { ids.splice(idx, 1); saveViewedIds(ids); }
                findRowById(rowId).removeClass('viewed-ticket');
                console.log('галочка стоит → ID не отмечается');
            } else if (sent === false) {
                // ★ Добавляем в куки ТОЛЬКО если тикет был новым (newMessage)
                // или если он уже был в viewedIds (тогда он просто остаётся)
                if (currentTicketIsNew) {
                    if (idx === -1) {
                        ids.push(rowId);
                        saveViewedIds(ids);
                        console.log('✅ Новый тикет, не ответили → добавили в viewedIds');
                    } else {
                        console.log('уже был в viewedIds, повторно не добавляем');
                    }
                } else {
                    console.log('⏭ Тикет НЕ новый (нет newMessage) → в viewedIds не добавляем');
                }
            } else {
                // sent === true — страховка
                if (idx !== -1) {
                    ids.splice(idx, 1);
                    saveViewedIds(ids);
                    console.log('✅ Страховка: ID удалён при закрытии (sent === true)');
                }
                console.log('ответили → ничего не добавляем');
            }

            console.log('куки после закрытия:', getCookie('viewedIds'));
            console.groupEnd();
        });

        /* ========== 4. Подсветка ========== */
        function highlightViewedTickets() {
            var viewedIds = getViewedIds();
            if (!viewedIds.length) {
                $('table.table tr[data-key]').removeClass('viewed-ticket');
                return;
            }
            $('table.table.table-striped.table-bordered.table-hover tr[data-key]').each(function () {
                var $row = $(this);
                var key = normalizeId($row.data('key') || $row.find('td').first().text());
                if (viewedIds.indexOf(key) !== -1) {
                    $row.addClass('viewed-ticket');
                } else {
                    $row.removeClass('viewed-ticket');
                }
            });
        }

        /* ========== 5. CSS ========== */
        $('<style>').text(
            'table.table tr.viewed-ticket > td { background-color: #fff3cd !important; }' +
            'table.table tr.viewed-ticket:hover > td { background-color: #ffe69c !important; }' +
            '.ignore-viewed-wrap { user-select: none; }'
        ).appendTo('head');

        /* ========== 6. Инициализация ========== */
        $(function () {
            ensureCheckbox();
            highlightViewedTickets();
            setInterval(ensureCheckbox, 1000);
            $(document).on('pjax:end', function () { ensureCheckbox(); highlightViewedTickets(); });
            $(document).ajaxComplete(function () { ensureCheckbox(); highlightViewedTickets(); });
            var observer = new MutationObserver(function () { ensureCheckbox(); highlightViewedTickets(); });
            observer.observe(document.body, { childList: true, subtree: true });
        });

        /* ========== 7. Отладка ========== */
        window.viewedDebug = {
            all: function () { return getViewedIds(); },
            has: function (id) { return isViewed(id); },
            add: function (id) {
                var ids = getViewedIds(); var norm = normalizeId(id);
                if (ids.indexOf(norm) === -1) { ids.push(norm); saveViewedIds(ids); }
                return getViewedIds();
            },
            remove: function (id) {
                var ids = getViewedIds(); var norm = normalizeId(id); var idx = ids.indexOf(norm);
                if (idx !== -1) { ids.splice(idx, 1); saveViewedIds(ids); }
                return getViewedIds();
            },
            clear: function () { saveViewedIds([]); return []; },
            raw: function () { return getCookie('viewedIds'); },
            findRow: function (id) { return findRowById(id); },
            current: function () { return { id: currentTicketId, wasViewed: currentTicketWasViewed, isNew: currentTicketIsNew }; },
            viewedRows: function () {
                return $('table.table tr.viewed-ticket').map(function () {
                    return normalizeId($(this).attr('data-key') || $(this).find('td').first().text());
                }).get();
            },
            dump: function () {
                console.group('[viewed] D U M P');
                console.log('location:', location.href);
                console.log('куки viewedIds (raw):', getCookie('viewedIds'));
                console.log('viewedIds (parsed):', getViewedIds());
                console.log('currentTicketId:', currentTicketId);
                console.log('currentTicketIsNew:', currentTicketIsNew);
                console.log('currentTicketWasViewed:', currentTicketWasViewed);
                console.log('data("rowId"):', $('#ticketModal').data('rowId'));
                console.log('data("sent"):', $('#ticketModal').data('sent'));
                console.log('галочка ignoreViewed:', $('#ignoreViewed').prop('checked'));
                console.log('строк с классом viewed-ticket:', $('table.table tr.viewed-ticket').length);
                var rows = [];
                $('table.table tr[data-key]').each(function () { rows.push(dumpRow($(this))); });
                console.table(rows);
                console.groupEnd();
            },
            trace: function (id) {
                var norm = normalizeId(id);
                var ids = getViewedIds();
                var idx = ids.indexOf(norm);
                console.group('[viewed] TRACE ' + norm);
                console.log('в viewedIds:', idx !== -1, '| индекс:', idx);
                console.log('все viewedIds:', ids);
                var $row = findRowById(norm);
                console.log('строка найдена:', $row.length > 0);
                if ($row.length) console.log('дамп строки:', dumpRow($row));
                console.log('currentTicketId совпадает:', currentTicketId === norm);
                console.groupEnd();
            },
            why: function (id) {
                var norm = normalizeId(id);
                var ids = getViewedIds();
                var idx = ids.indexOf(norm);
                var $row = findRowById(norm);
                console.group('[viewed] WHY ' + norm);
                console.log('1. Есть в viewedIds?', idx !== -1, '(индекс', idx + ')');
                console.log('2. Строка найдена?', $row.length > 0);
                if ($row.length) {
                    console.log('   классы строки:', $row.attr('class'));
                    console.log('   data-key:', $row.attr('data-key'));
                    console.log('   первая ячейка:', normalizeId($row.find('td').first().text()));
                    console.log('   newMessage?', $row.hasClass('newMessage'));
                }
                console.log('3. currentTicketId:', currentTicketId, '| совпадает?', currentTicketId === norm);
                console.log('4. data("rowId") в модалке:', $('#ticketModal').data('rowId'));
                console.log('5. data("sent"):', $('#ticketModal').data('sent'));
                console.log('6. Галочка ignoreViewed:', $('#ignoreViewed').prop('checked'));
                console.log('7. Модалка открыта?', $('#ticketModal').is(':visible'));
                console.groupEnd();
            }
        };

        console.log('[viewed] Скрипт инициализирован на', location.href);
        console.log('[viewed] Отладка: viewedDebug.dump(), viewedDebug.trace(id), viewedDebug.why(id)');
    });
})();
