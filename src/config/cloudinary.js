const cloudinary = require('cloudinary').v2;

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
  secure: true,
});

function uploadBufferToCloudinary(buffer, folder = 'sevadesk/documents', originalname = 'file') {
  return new Promise((resolve, reject) => {
    const cleanName = String(originalname || 'file')
      .replace(/\.[^/.]+$/, '')
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .slice(0, 60);

    const uploadStream = cloudinary.uploader.upload_stream(
      {
        folder,
        resource_type: 'auto',
        public_id: `${Date.now()}_${cleanName}`,
        use_filename: false,
      },
      (error, result) => {
        if (error) return reject(error);
        resolve(result);
      }
    );

    uploadStream.end(buffer);
  });
}

async function deleteFromCloudinary(publicId, resourceType = 'image') {
  if (!publicId) return null;
  try {
    return await cloudinary.uploader.destroy(publicId, {
      resource_type: resourceType || 'image',
    });
  } catch (err) {
    // Fallback try raw if resourceType wasn't exact
    if (resourceType !== 'raw') {
      try {
        return await cloudinary.uploader.destroy(publicId, { resource_type: 'raw' });
      } catch (_) {
        return null;
      }
    }
    return null;
  }
}

module.exports = {
  cloudinary,
  uploadBufferToCloudinary,
  deleteFromCloudinary,
};
