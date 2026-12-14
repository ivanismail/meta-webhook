const crypto = require('crypto');
const fs = require('fs/promises');
const path = require('path');

const MEDIA_TYPES = {
  image: {
    directory: 'images',
    mimeTypes: {
      'image/jpeg': 'jpg',
      'image/png': 'png',
      'image/webp': 'webp',
    },
  },
  document: {
    directory: 'documents',
    mimeTypes: {
      'application/pdf': 'pdf',
      'application/msword': 'doc',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
        'docx',
      'application/vnd.ms-excel': 'xls',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':
        'xlsx',
      'application/vnd.ms-powerpoint': 'ppt',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation':
        'pptx',
      'text/plain': 'txt',
    },
  },
  video: {
    directory: 'videos',
    mimeTypes: {
      'video/mp4': 'mp4',
      'video/3gpp': '3gp',
    },
  },
  audio: {
    directory: 'audio',
    mimeTypes: {
      'audio/aac': 'aac',
      'audio/mp4': 'm4a',
      'audio/mpeg': 'mp3',
      'audio/amr': 'amr',
      'audio/ogg': 'ogg',
    },
  },
};

const META_MEDIA_HOSTS = ['lookaside.fbsbx.com', 'fbcdn.net', 'fbsbx.com'];

function getAllowedMediaUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch (error) {
    throw new Error('Meta returned an invalid media URL');
  }

  const hostname = url.hostname.toLowerCase();
  const isAllowedHost = META_MEDIA_HOSTS.some(
    (host) => hostname === host || hostname.endsWith(`.${host}`)
  );
  if (
    url.protocol !== 'https:' ||
    !isAllowedHost ||
    url.username ||
    url.password ||
    (url.port && url.port !== '443')
  ) {
    throw new Error('Meta returned a media URL with an unsupported host');
  }

  return url;
}

function tenantDirectoryName(tenantId) {
  if (typeof tenantId !== 'string' || !tenantId.trim()) {
    throw new Error('WhatsApp tenant ID is missing');
  }

  const normalized = tenantId.trim();
  const safeName = normalized
    .replace(/[^A-Za-z0-9_-]/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80) || 'tenant';

  if (safeName === normalized) return safeName;

  const suffix = crypto
    .createHash('sha256')
    .update(normalized)
    .digest('hex')
    .slice(0, 12);
  return `${safeName}-${suffix}`;
}

async function fetchMediaFile(url, accessToken) {
  let targetUrl = getAllowedMediaUrl(url);

  for (let redirects = 0; redirects <= 3; redirects += 1) {
    const response = await fetch(targetUrl, {
      headers: { Authorization: `Bearer ${accessToken}` },
      redirect: 'manual',
    });

    if (response.status < 300 || response.status >= 400) return response;

    const location = response.headers.get('location');
    if (!location || redirects === 3) {
      throw new Error('Meta media download exceeded the redirect limit');
    }
    targetUrl = getAllowedMediaUrl(new URL(location, targetUrl).toString());
  }

  throw new Error('Meta media download exceeded the redirect limit');
}

async function readMediaBody(response, maxBytes) {
  const contentLength = response.headers.get('content-length');
  if (contentLength && /^\d+$/.test(contentLength) && Number(contentLength) > maxBytes) {
    throw new Error(`Media file exceeds the ${maxBytes}-byte size limit`);
  }
  if (!response.body) {
    throw new Error('Meta returned an empty media response');
  }

  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    const buffer = Buffer.from(chunk);
    size += buffer.length;
    if (size > maxBytes) {
      throw new Error(`Media file exceeds the ${maxBytes}-byte size limit`);
    }
    chunks.push(buffer);
  }

  if (size === 0) {
    throw new Error('Meta returned an empty media file');
  }
  return Buffer.concat(chunks, size);
}

async function downloadIncomingMedia({
  mediaId,
  messageType,
  tenantId,
}) {
  const typeInfo = MEDIA_TYPES[messageType];
  if (!typeInfo) {
    throw new Error(`Unsupported WhatsApp media type: ${messageType}`);
  }
  if (typeof mediaId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(mediaId)) {
    throw new Error('Meta returned an invalid media ID');
  }

  const accessToken = process.env.WHATSAPP_ACCESS_TOKEN;
  if (!accessToken) {
    throw new Error('WHATSAPP_ACCESS_TOKEN is not configured');
  }

  const mediaInfoResponse = await fetch(
    `https://graph.facebook.com/v26.0/${encodeURIComponent(mediaId)}`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!mediaInfoResponse.ok) {
    throw new Error(`Meta media lookup failed with HTTP ${mediaInfoResponse.status}`);
  }

  let mediaInfo;
  try {
    mediaInfo = await mediaInfoResponse.json();
  } catch (error) {
    throw new Error('Meta returned an invalid media lookup response');
  }
  if (mediaInfo.id !== mediaId || typeof mediaInfo.url !== 'string') {
    throw new Error('Meta media lookup response is missing the media URL');
  }
  if (mediaInfo.messaging_product && mediaInfo.messaging_product !== 'whatsapp') {
    throw new Error('Meta returned media for an unexpected messaging product');
  }

  const mediaResponse = await fetchMediaFile(mediaInfo.url, accessToken);
  if (!mediaResponse.ok) {
    throw new Error(`Meta media download failed with HTTP ${mediaResponse.status}`);
  }

  const mimeType = (mediaResponse.headers.get('content-type') || '')
    .split(';', 1)[0]
    .trim()
    .toLowerCase();
  const extension = typeInfo.mimeTypes[mimeType];
  if (!extension) {
    throw new Error(
      `Meta returned unsupported MIME type ${mimeType || '(missing)'} for ${messageType}`
    );
  }

  const maxBytes = Number(process.env.WHATSAPP_MEDIA_MAX_BYTES || 10 * 1024 * 1024);
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    throw new Error('WHATSAPP_MEDIA_MAX_BYTES must be a positive integer');
  }
  const fileBuffer = await readMediaBody(mediaResponse, maxBytes);

  const tenantName = tenantDirectoryName(tenantId);
  const relativeDirectory = path.join(
    'whatsapp',
    tenantName,
    typeInfo.directory
  );
  const storageDirectory = path.join(__dirname, '..', 'uploads', relativeDirectory);
  await fs.mkdir(storageDirectory, { recursive: true });

  const fileName = `${mediaId}-${crypto.randomUUID()}.${extension}`;
  await fs.writeFile(path.join(storageDirectory, fileName), fileBuffer, {
    flag: 'wx',
  });

  console.log('[MEDIA DEBUG]', {
    relativeDirectory,
    fileName,
  });

  return `/uploads/${relativeDirectory
    .split(path.sep)
    .map(encodeURIComponent)
    .join('/')}/${encodeURIComponent(fileName)}`;
}

module.exports = {
  downloadIncomingMedia,
  MEDIA_TYPES,
};
