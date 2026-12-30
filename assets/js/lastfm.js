let apiKey;
let sessionKey;
let savedScrobbles = {};

document.addEventListener('DOMContentLoaded', async function () {
    apiKey = await getApiKey();
    // get session token, either from cookie or fetch it anew using the callback-provided token in URL
    sessionKey = await getStoredSessionKey();
    const authToken = new URLSearchParams(location.search).get('token');
    if (authToken) {
        sessionKey = await fetchSessionKey(authToken);
        // remove token from url
        history.pushState(null, null, location.href.replace(/[?&]token=\S+/, ''));
    }
    if (sessionKey) {
        $('#authenticate').addClass('hide');
        $('#authenticated').removeClass('hide');
        $('.enableOnAuthenticated').prop('disabled', false);
    }
});

function sort(array) {
    return array.sort(Intl.Collator().compare);
}

function csvToArray(str) {
    return str.split(',').map(tag => tag.trim()).filter(item => item);
}

function fmtDate(date) {
    if (new Date().toLocaleDateString() === date.toLocaleDateString()) {
        return date.toLocaleTimeString('en-GB', { hour: 'numeric', minute: 'numeric' });
    }
    const sameYear = new Date().getFullYear() == date.getFullYear();
    return date.toLocaleString(
        'en-GB',
        { day: 'numeric', month: 'short', year: sameYear ? undefined : 'numeric', hour: 'numeric', minute: 'numeric' }
    );
}

function formatLastfmUrl(url, user) {
    const urlParts = url.replace(/^.+\/music\/(\+noredirect\/)?/, '').split('/');
    const [artist, album, track] = urlParts;
    const decodePart = part => decodeURIComponent(part).replace(/\+/g, ' ');
    const base = user ? `user/${user}/library/music` : 'music'
    return (
        `<b><a href="https://last.fm/${base}/${artist}">${decodePart(artist)}</a></b>`
        + (album && album !== '_' ? ` / <a href="https://last.fm/${base}/${artist}/${album}">${decodePart(album)}</a>` : '')
        + (track ? ` - <a href="https://last.fm/${base}/${artist}/_/${track}">${decodePart(track)}</a>` : '')
    );
}

function urlToPlain(url) {
    return decodeURI(url)
        .replace(/^.+last.fm.music./, '')
        .replace(/.noredirect./, '')
        .replace(/,/g, encodeURIComponent(','))
        .replace(/\+/g, ' ');
}

async function getData(query) {
    const apiKey = await getApiKey();
    const response = await fetch(`https://ws.audioscrobbler.com/2.0/?api_key=${apiKey}&format=json&${query}`, { method: 'GET' });
    if (!response.ok) {
        console.error(response);
        throw new Error(`HTTP error ${response.status}`);
    }
    const data = await response.json();
    return data;
}

async function getApiKey() {
    const response = await fetch(`/.netlify/functions/lastfm-token`);
    const data = await response.json();
    return API_KEY = data;
}

// TODO error code 4 - This token has not been issued
async function genApiSig(params) {
    // add mandatory params
    params.api_key = await getApiKey();

    const paramString = Object.keys(params).sort().map(key => `${key}${params[key]}`).join('');
    const response = await fetch('/.netlify/functions/lastfm-sign?string=' + encodeURIComponent(paramString));
    const apiSig = await response.json();
    return apiSig;
}

/** @note Redirects the user */
async function getRequestToken() {
    const apiKey = await getApiKey();
    const lastfmAuthURL = `https://www.last.fm/api/auth/?api_key=${apiKey}&cb=${location.href}`;
    location.href = lastfmAuthURL;
}

async function getStoredSessionKey() {
    const savedSessionKey = await window.cookieStore?.get('lastfm_sessionkey').then(x => x?.value);
    if (savedSessionKey) {
        sessionKey = savedSessionKey;
        return sessionKey;
    }
}

async function fetchSessionKey(authToken) {
    const method = 'auth.getSession';
    const apiSig = await genApiSig({ method, token: authToken });
    const data = await getData(`method=${method}&token=${authToken}&api_sig=${apiSig}`);
    sessionKey = data.session?.key ?? null;
    await window.cookieStore?.set('lastfm_sessionkey', sessionKey, {
        expires: new Date(Date.now() + 1000 * 60 * 60 * 24 * 10) // 10 days
    })
    return sessionKey;
}

async function getTaggedItems(username, tag) {
    const itemURLs = { all: [], artist: [], album: [], track: [] };
    for (const type of ['album', 'track']) {
        const collatedUrls = [];
        // Loop through each page
        for (let i = 1; ; i++) {
            const data = await getData(`method=user.getpersonaltags&taggingtype=${type}&user=${username}&tag=${tag}&limit=1000&page=${i}`);
            const urls = data.taggings[type + 's'][type].map(item => item.url);
            collatedUrls.push(...urls);

            const attrs = data.taggings['@attr'];
            if (attrs.page >= attrs.totalPages) {
                // This is the last page: exit
                break;
            }
        }
        itemURLs[type] = collatedUrls;
        itemURLs.all.push(...collatedUrls);
    }

    return itemURLs;
}

async function getCommonTaggedItems(type = 'all', username, ...tags) {
    const itemsCount = {};
    for (const tag of tags) {
        const items = await getTaggedItems(username, tag).then(urls => urls[type]);
        for (const item of items) {
            itemsCount[item] ??= 0;
            itemsCount[item]++;
        }
    }
    const common = Object.keys(itemsCount).filter(item => itemsCount[item] === tags.length);
    return common;
}

async function getAllTaggedItems(type = 'all', username, ...tags) {
    const result = [];
    for (const tag of tags) {
        result.push(...await getTaggedItems(username, tag).then(urls => urls[type]));
    }
    return [...new Set(result)];
}

async function getLikedTracks(username) {
    const collatedUrls = [];
    for (let i = 1; ; i++) {
        const data = await getData(`method=user.getLovedTracks&user=${username}&limit=1000&page=${i}`);
        const urls = data.lovedtracks.track.map(track => track.url);
        collatedUrls.push(...urls);

        const attrs = data.lovedtracks['@attr'];
        if (attrs.page >= attrs.totalPages) {
            // This is the last page: exit
            break;
        }
    }
    return collatedUrls;
}

async function sendPostRequest(input) {
    if (!sessionKey) {
        alert('Not authenticated yet');
        throw new Error('Not authenticated yet');
    }

    for (const key of Object.keys(input))
        input[key] = decodeURIComponent(input[key]);

    const params = { ...input, api_key: apiKey, sk: sessionKey };
    const apiSig = await genApiSig(params);
    params.api_sig = apiSig;
    params.format = 'json';

    const response = await fetch('https://ws.audioscrobbler.com/2.0/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(params),
    });
    if (!response.ok) {
        console.error(response);
        throw new Error(`HTTP error ${response.status}`);
    }
    const data = await response.json();
    return data;
}

async function formGetTaggedTracks() {
    const MAX_TAGS = 5;

    const loading = $('#getter_loading');

    const mode = $('#gettagged_mode').val();
    const type = $('#gettagged_items').val();
    const username = $('#gettagged_username').val();
    const tags = csvToArray($('#gettagged_tags-include').val());
    const tagsExclude = csvToArray($('#gettagged_tags-exclude').val());

    if (!username || !tags.length)
        return alert('Please input all fields');
    if (tags.length > MAX_TAGS)
        return alert('Too many tags: max of ' + MAX_TAGS);

    let trackURLs;
    try {
        loading.text('Loading... (0/2)');
        const getItemsFunc = mode === 'and' ? getCommonTaggedItems : getAllTaggedItems;
        trackURLs = await getItemsFunc(type, username, ...tags);
        loading.text('Loading... (1/2)');
        if (tagsExclude.length) {
            const exclTrackURLs = await getItemsFunc(type, username, ...tagsExclude);
            trackURLs = trackURLs.filter(url => !exclTrackURLs.includes(url));
        }
        loading.text('Loading... (2/2)');
    }
    catch (err) {
        loading.text('');
        return alert('Error: ' + err.message);
    }
    const tracks = sort(trackURLs.map(urlToPlain));

    const linkTags = tags => tags.map(tag => `<a href="https://last.fm/user/${username}/tags/${tag}">${tag}</a>`);
    const fmtTags = tags => linkTags(tags).map(tag => `"${tag}"`).join(mode === 'and' ? ' + ' : ' / ');
    const desc = `From ${username} tagged ${fmtTags(tags)} ${tagsExclude.length ? ` and not ${fmtTags(tagsExclude)}` : ''}`;
    const plainContent = tracks.join(', ');
    const fmtdContent = `<ul>${sort(trackURLs.map(url => formatLastfmUrl(url))).map(track => `<li>${track}</li>`).join('')}</ul>`;
    $('#matchedtracks_subtitle').html(desc);
    $('#matchedtracks_plain').html(plainContent);
    $('#matchedtracks_formatted').html(fmtdContent);

    loading.text('');
}

async function formGetLikedTracks() {
    const loading = $('#getter_loading');

    const username = $('#getliked_username').val();
    if (!username)
        return alert('Please enter a username');

    let trackURLs;
    try {
        loading.text('Loading...');
        trackURLs = await getLikedTracks(username);
    }
    catch (err) {
        loading.text('');
        return alert('Error: ' + err.message);
    }
    const tracks = sort(trackURLs.map(urlToPlain));

    const desc = `${username}'s <a href="https://www.last.fm/user/${username}/loved">liked tracks</a>`;
    const plainContent = tracks.join(', ');
    const fmtdContent = `<ul>${sort(trackURLs.map(url => formatLastfmUrl(url))).map(track => `<li>${track}</li>`).join('')}</ul>`;
    $('#matchedtracks_subtitle').html(desc);
    $('#matchedtracks_plain').html(plainContent);
    $('#matchedtracks_formatted').html(fmtdContent);

    loading.text('');
}

async function formTagTracks() {
    const MAX_TAGS = 10;

    const loading = $('#addtags_loading');
    loading.text('Loading...');

    const tagLog = $('#tagtracks_log');
    const failLog = $('#tagtracks_log-failed');
    tagLog.html('');
    failLog.html('');

    const itemsList = csvToArray($('#addtags_tracks').val());
    const tagsAdd = csvToArray($('#addtags_tags').val());
    const tagsRemove = csvToArray($('#addtags_deletions').val());

    if (!itemsList.length || !(tagsAdd.length || tagsRemove.length))
        return alert('Please input all fields');
    if (tagsAdd.length > MAX_TAGS || tagsRemove > MAX_TAGS)
        return alert('Too many tags: max of ' + MAX_TAGS);

    let i = 0;
    for (const itemURL of itemsList) {
        const [artist, album, track] = itemURL.split('/');
        // Artist tagging
        if (!track && !album) {
            // Add artist tags
            if (tagsAdd.length) {
                await sendPostRequest({ method: 'artist.addTags', tags: tagsAdd, artist })
                    .then(() => {
                        tagLog.append(`${artist}: tagged with ${tagsAdd}\n`);
                    })
                    .catch((err) => {
                        console.error(err);
                        tagLog.append(`${artist}: could not tag with ${tagsAdd}\n`);
                        failLog.append(`${artist}: +${tagsAdd}\n`);
                    })
            }
            // Remove artist tags
            for (const tag of tagsRemove) {
                await sendPostRequest({ method: 'artist.removeTag', tag, artist })
                    .then(() => {
                        tagLog.append(`${artist}: removed tag ${tag}\n`);
                    })
                    .catch((err) => {
                        console.error(err);
                        tagLog.append(`${artist}: could not remove tag ${tag}\n`);
                        failLog.append(`${artist}: -${tag}\n`);
                    })
            }
        }
        // Album tagging
        else if (album && album !== '_') {
            // Add album tags
            if (tagsAdd.length) {
                await sendPostRequest({ method: 'album.addTags', tags: tagsAdd, artist, album })
                    .then(() => {
                        tagLog.append(`${artist} / ${album}: tagged with ${tagsAdd}\n`);
                    })
                    .catch((err) => {
                        console.error(err);
                        tagLog.append(`${artist} / ${album}: could not tag with ${tagsAdd}\n`);
                        failLog.append(`${artist}/${album}: +${tagsAdd}\n`);
                    })
            }
            // Remove album tags
            for (const tag of tagsRemove) {
                await sendPostRequest({ method: 'album.removeTag', tag, artist, album })
                    .then(() => {
                        tagLog.append(`${artist} / ${album}: removed tag ${tag}\n`);
                    })
                    .catch((err) => {
                        console.error(err);
                        tagLog.append(`${artist} / ${album}: could not remove tag ${tag}\n`);
                        failLog.append(`${artist}/${album}: -${tag}\n`);
                    })
            }
        }
        // Track tagging
        else {
            // Add track tags
            if (tagsAdd.length) {
                await sendPostRequest({ method: 'track.addTags', tags: tagsAdd, artist, track })
                    .then(() => {
                        tagLog.append(`${artist} - ${track}: tagged with ${tagsAdd}\n`);
                    })
                    .catch((err) => {
                        console.error(err);
                        tagLog.append(`${artist} - ${track}: could not tag with ${tagsAdd}\n`);
                        failLog.append(`${artist}/_/${track}: +${tagsAdd}\n`);
                    })
            }
            // Remove track tags
            for (const tag of tagsRemove) {
                await sendPostRequest({ method: 'track.removeTag', tag, artist, track })
                    .then(() => {
                        tagLog.append(`${artist} - ${track}: removed tag ${tag}\n`);
                    })
                    .catch((err) => {
                        console.error(err);
                        tagLog.append(`${artist} - ${track}: could not remove tag ${tag}\n`);
                        failLog.append(`${artist}/_/${track}: -${tag}\n`);
                    })
            }
        }
        loading.text(`Tagging... (${++i} / ${itemsList.length} done)`);
    }

    loading.text('');
}

// TODO: actually kill the request
function killTagAdding() {
    const tagLogContent = $('#tagtracks_log').val();
    alert(`Killing. \n Tags: \n ${tagLogContent} \n Press OK to reload`);
    location.reload();
}

function changeFetchForm() {
    const method = $('#fetching-method').val();
    $('.toggleable-form').addClass('hide');
    $(`#${method}_form`).removeClass('hide');
}

async function loadUserScrobbles() {
    const username = document.getElementById('username').value;
    const outputTitle = document.getElementById('scrobbles-title');
    const output = document.getElementById('scrobbles-list');
    outputTitle.innerText = `Recent Scrobbles for ${username} (Loading...)`;
    output.style.opacity = '50%';
    output.querySelectorAll('input').forEach(x => x.disabled = true);

    const data = await getData(`method=user.getRecentTracks&user=${username}&limit=50&page=1`);
    const list = data.recenttracks.track.map(track => {
        const url = track.url.replace(/(?<=\/)_(?=\/)/, encodeURIComponent(track.album['#text']) || '_'); // include album
        return {
            url,
            artist: track.artist['#text'],
            album: track.album['#text'],
            name: track.name,
            date: track.date?.uts ? new Date(track.date.uts * 1000) : null,
        };
    });
    outputTitle.innerText = `Recent Scrobbles for ${username} (${list.length})`;
    const listItems = [];
    for (const item of list) {
        const id = `${encodeURIComponent(item.artist)}/${encodeURIComponent(item.album)}/${encodeURIComponent(item.name)}@${item.date?.getTime() ?? ''}`;
        const dateText = item.date ? fmtDate(item.date) : 'now';
        listItems.push(`
            <li>
                <label>
                    <input type="checkbox" id="${id}" />
                    ${formatLastfmUrl(item.url)}
                    (<span class="scrobble-time">${dateText}</span>)
                    ${savedScrobbles[id] ? ' ✅' : ''}
                </label>
            </li>
        `);
    }
    output.innerHTML = `<ul>${listItems.join('')}</ul>`;
    output.style.opacity = null;
    output.querySelectorAll('input').forEach(x => x.disabled = false);
}

async function scrobbleSelected(withAlbum = true) {
    const inputs = [...document.querySelectorAll('#scrobbles-list input[type="checkbox"]')];
    const selectedInputs = [...document.querySelectorAll('#scrobbles-list input[type="checkbox"]:checked')];
    for (const input of inputs) {
        input.disabled = true;
    }
    const selected = selectedInputs.map(input => {
        const [parts, date] = input.id.split('@');
        const [artist, album, track] = parts.split('/').map(decodeURIComponent);
        return {
            artist,
            album: withAlbum && album || undefined,
            track,
            date: date ? new Date(parseInt(date)) : new Date()
        };
    });
    const confirmation = confirm(
        'Tracks to scrobble:\n'
        + selected.map((item, i) =>
            ` ${(i + 1).toString().padStart(2, ' ')}. ${item.artist} ${item.album ? `/ ${item.album}` : ''} - ${item.track} (${fmtDate(item.date)})`
        ).join('\n')
        + '\nPress OK to save these scrobbles.'
    );
    if (!confirmation) {
        for (const input of document.querySelectorAll('#scrobbles-list input[type="checkbox"]')) {
            input.disabled = false;
        }
        return;
    }
    const response = await sendPostRequest({
        method: 'track.scrobble',
        ...Object.fromEntries(selected.flatMap((item, i) => Object.entries({
            [`artist[${i}]`]: item.artist,
            ...(item.album ? { [`album[${i}]`]: item.album } : {}),
            [`track[${i}]`]: item.track,
            [`timestamp[${i}]`]: Math.floor(item.date.getTime() / 1000),
        }))),
    });
    const scrobbleResults = Array.isArray(response.scrobbles.scrobble) ? response.scrobbles.scrobble : [response.scrobbles.scrobble]
    const nonOkScrobbles = scrobbleResults.filter(scrobble => scrobble.ignoredMessage.code != '0');
    if (nonOkScrobbles.length) {
        alert('Problems:\n'
            + nonOkScrobbles.map(scrobble => {
                const { artist, album, track, ignoredMessage } = scrobble;
                return ` - ${artist['#text']}${album ? ` / ${album['#text']}` : ''} - ${track['#text']}: ${ignoredMessage['#text']}`;
            }).join('\n')
        );
    }
    for (const input of inputs) {
        input.disabled = false;
    }
    for (const input of selectedInputs) {
        input.checked = false;
        savedScrobbles[input.id] = true;
        input.parentElement.appendChild(document.createTextNode(' ✅'));
    }
}

/** @type {{ [name: string]: Array<{ index: number, trackArtist: string, trackTitle: string, albumArtist: string, albumTitle: string, length: `${number}:${number}` }> }} */
let userTrackLists = {};

async function loadUploadedFile() {
    const [file] = $('#trackListFile').getElement().files;
    const contents = await file.text();
    userTrackLists = JSON.parse(contents);
    $('#loadUploadedFile').addClass('hide');
    updateAlbumLibrary();
}

function showCreateNewTrackListForm() {
    $('#createTrackListForm').removeClass('hide');
    $('#createNewTrackList').addClass('hide');
    $('#createdTrackListNotice').addClass('hide');
}

function saveTrackList() {
    const albumTitle = $('#trackListName').val();
    const albumArtist = $('#trackListArtist').val();
    const side = $('#trackListSide').val();
    const contents = $('#trackListTextarea').val();
    const name = albumTitle + (side ? ` (Side ${side})` : '');
    userTrackLists[name] = [];
    const lines = contents.match(/^\S+\s+.+\s+\d+:\d+$/gm);
    for (const line of lines) {
        const index = line.match(/^\S+/)[0];
        const length = line.match(/\d+:\d+$/)[0];
        const trackTitle = line.replace(index, '').replace(length, '').replace(/^.+–/, '').trim();
        userTrackLists[name].push({ index, trackArtist: albumArtist, trackTitle, albumArtist, albumTitle, length });
    }
    $('#trackListName').val('');
    $('#trackListArtist').val('');
    $('#trackListSide').val('');
    $('#trackListTextarea').val('');
    $('#createTrackListForm').addClass('hide');
    $('#createNewTrackList').removeClass('hide');
    $('#createdTrackListNotice').removeClass('hide');
    updateAlbumLibrary();
}

function downloadTrackLists() {
    const contents = JSON.stringify(userTrackLists);
    const filename = 'UserTrackLists-' + (+new Date()) + ' (nixinova.com).json';
    const blob = new Blob([contents], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
}

const scrobbleSelector = str => `scrobble_${str.replace(/\W/g, '_')}`;

function updateAlbumLibrary() {
    let html = '<h4>Track lists</h4>';
    for (const [name, data] of Object.entries(userTrackLists)) {
        html += `<li>
            <strong>${name}</strong> by ${data[0].albumArtist}
            <button type="button" id="${scrobbleSelector(name)}">Scrobble</button>
        </li>`;
    }
    $('#albumLibrary').html(`<ul>${html}</ul>`);
    for (const name in userTrackLists) {
        $(`#${scrobbleSelector(name)}`).getElement().addEventListener('click', () => scrobbleSavedTrackList(name));
    }
}

// note: we save scrobbles into the future
async function scrobbleSavedTrackList(trackListNameWithSide) {
    const trackListData = userTrackLists[trackListNameWithSide];
    const postData = {};
    let runtimeSecs = 0;
    const now = new Date().getTime() / 1000; // time is utc seconds
    trackListData.forEach((item, i) => {
        postData[`artist[${i}]`] = item.trackArtist;
        postData[`album[${i}]`] = item.albumTitle;
        postData[`track[${i}]`] = item.trackTitle;
        postData[`timestamp[${i}]`] = Math.floor(now + runtimeSecs);

        // increment elapsed time
        const [min, sec] = item.length.split(':').map(Number);
        runtimeSecs += min * 60 + sec;
    });
    const scrobbleBtn = $(`#${scrobbleSelector(trackListNameWithSide)}`);
    scrobbleBtn.html('Scrobbling...');
    const response = await sendPostRequest({ method: 'track.scrobble', ...postData });
    const scrobbleResults = Array.isArray(response.scrobbles.scrobble) ? response.scrobbles.scrobble : [response.scrobbles.scrobble]
    const nonOkScrobbles = scrobbleResults.filter(scrobble => scrobble.ignoredMessage.code != '0');
    if (nonOkScrobbles.length) {
        alert('Problem occurred when scrobbling:\n'
            + nonOkScrobbles.map(scrobble => {
                const { artist, album, track, ignoredMessage } = scrobble;
                return ` - ${artist['#text']}${album ? ` / ${album['#text']}` : ''} - ${track['#text']}: ${ignoredMessage['#text']}`;
            }).join('\n')
        );
    }
    scrobbleBtn.html('Scrobble again');
}

/* Copyright © Nixinova 2026 */
