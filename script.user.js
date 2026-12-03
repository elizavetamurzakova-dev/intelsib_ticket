// ==UserScript==
// @name         LK Intelsib — подсветка просмотренных тикетов
// @namespace    https://lk.intelsib.ru/
// @version      1.0
// @updateURL    https://raw.githubusercontent.com/elizavetamurzakova-dev/intelsib_ticket/main/script.user.js
// @downloadURL  https://raw.githubusercontent.com/elizavetamurzakova-dev/intelsib_ticket/main/script.user.js
// @description  Подсвечивает новые тикеты, которые открывали, но не отвечали. Куки viewedIds.
// @author       you
// @match        https://lk.intelsib.ru/ticket/ticket/index*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(function () {
    'use strict';

    // ---------- ждём jQuery ----------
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

        /* ========== Помощники для куки ========== */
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
            return raw ? JSON.parse(raw) : [];
        }
        function saveViewedIds(ids) {
            setCookie('viewedIds', JSON.stringify(ids), 30);
        }

        /* ========== Проверка: есть ли ID в куки ========== */
        function isViewed(rowId) {
            return getViewedIds().indexOf(String(rowId)) !== -1;
        }

        /* ========== 0. Вставка галочки в модалку ========== */
        // модалка может создаваться позже — следим за её появлением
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

        /* ========== 1. Клик по новому тикету ========== */
        $(document).on('click', 'tr.newMessage', function () {
            var rowId = String($(this).attr('data-key') || $(this).find('td').first().text().trim());
            $('#ticketModal').data('sent', false).data('rowId', rowId);
            $('#ignoreViewed').prop('checked', false);

            console.log('[viewed] Открыли новый тикет, ID =', rowId);
            console.log('[viewed] Уже в viewedIds:', isViewed(rowId));
        });

        /* ========== 2. Кнопка «Отправить» ========== */
        $(document).on('click', '#ticketModal button:contains("Отправить")', function () {
            var $m = $('#ticketModal');
            $m.data('sent', true);

            var rowId = $m.data('rowId');
            if (rowId === undefined) return;
            rowId = String(rowId);

            var ignore = $('#ignoreViewed').prop('checked');
            var ids = getViewedIds();
            var idx = ids.indexOf(rowId);

            if (idx !== -1) {
                ids.splice(idx, 1);
                saveViewedIds(ids);
                $('table.table tr[data-key="' + rowId + '"]').removeClass('viewed-ticket');
            }

            console.log('[viewed] Отправить → sent = true | ignore =', ignore);
            console.log('[viewed] Был в viewedIds до отправки:', idx !== -1);
            console.log('[viewed] куки viewedIds:', getCookie('viewedIds'));
        });

        /* ========== 3. Закрытие ========== */
        $(document).on('click', '#ticketModal button.close', function () {
            var $m = $('#ticketModal');
            var sent  = $m.data('sent');
            var rowId = $m.data('rowId');

            if (rowId === undefined) {
                console.log('[viewed] Пропуск: модалка открыта не через tr.newMessage');
                return;
            }

            rowId = String(rowId);

            var ignore = $('#ignoreViewed').prop('checked');
            var ids = getViewedIds();
            var idx = ids.indexOf(rowId);

            console.log('[viewed] Закрыть → sent =', sent, '| rowId =', rowId, '| ignore =', ignore);
            console.log('[viewed] Был в viewedIds до закрытия:', idx !== -1);

            if (ignore) {
                if (idx !== -1) {
                    ids.splice(idx, 1);
                    saveViewedIds(ids);
                }
                $('table.table tr[data-key="' + rowId + '"]').removeClass('viewed-ticket');
                console.log('[viewed] Галочка стоит → ID не отмечается');
            } else if (sent === false) {
                if (idx === -1) {
                    ids.push(rowId);
                    saveViewedIds(ids);
                    console.log('[viewed] Не ответили → добавили в viewedIds');
                } else {
                    console.log('[viewed] Не ответили → уже был в viewedIds, повторно не добавляем');
                }
            } else {
                console.log('[viewed] Ответили → ничего не добавляем');
            }

            console.log('[viewed] куки viewedIds:', getCookie('viewedIds'));
        });

        /* ========== 4. Подсветка ========== */
        function highlightViewedTickets() {
            var viewedIds = getViewedIds();
            if (!viewedIds.length) {
                $('table.table tr[data-key]').removeClass('viewed-ticket');
                return;
            }
            $('table.table.table-striped.table-bordered.table-hover tr[data-key]').each(function () {
                var key = String($(this).data('key'));
                if (isViewed(key)) {
                    $(this).addClass('viewed-ticket');
                } else {
                    $(this).removeClass('viewed-ticket');
                }
            });
        }

        /* ========== 5. CSS-стили ========== */
        $('<style>')
            .text(
                'table.table tr.viewed-ticket > td { background-color: #fff3cd !important; }' +
                'table.table tr.viewed-ticket:hover > td { background-color: #ffe69c !important; }' +
                '.ignore-viewed-wrap { user-select: none; }'
            )
            .appendTo('head');

        /* ========== 6. Инициализация ========== */
        $(function () {
            ensureCheckbox();
            highlightViewedTickets();

            // модалка может появиться позже — периодически проверяем
            setInterval(ensureCheckbox, 1000);

            // Yii GridView с pjax / обычный ajax
            $(document).on('pjax:end', function () {
                ensureCheckbox();
                highlightViewedTickets();
            });
            $(document).ajaxComplete(function () {
                ensureCheckbox();
                highlightViewedTickets();
            });

            // на случай, если таблица рендерится без ajax — наблюдаем за DOM
            var observer = new MutationObserver(function () {
                ensureCheckbox();
                highlightViewedTickets();
            });
            observer.observe(document.body, { childList: true, subtree: true });
        });

        /* ========== 7. Отладка из консоли ========== */
        window.viewedDebug = {
            all: function () { return getViewedIds(); },
            has: function (id) { return isViewed(id); },
            add: function (id) {
                var ids = getViewedIds();
                if (ids.indexOf(String(id)) === -1) {
                    ids.push(String(id));
                    saveViewedIds(ids);
                }
                return getViewedIds();
            },
            remove: function (id) {
                var ids = getViewedIds();
                var idx = ids.indexOf(String(id));
                if (idx !== -1) { ids.splice(idx, 1); saveViewedIds(ids); }
                return getViewedIds();
            },
            clear: function () { saveViewedIds([]); return []; },
            raw: function () { return getCookie('viewedIds'); }
        };

        console.log('[viewed] Скрипт инициализирован на', location.href);
    });
})();
