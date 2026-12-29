import type { NextFunction, Request, Response } from "express";
import multer from "multer";
import { env } from "../../config/env.js";
import { AppError } from "../../common/errors/AppError.js";
import { ErrorCodes } from "../../common/errors/errorCodes.js";
import { checkAttachmentType } from "./attachment-types.js";
import { inspectAttachment } from "./attachment-inspection.js";

const maxMb = Math.round((env.ATTACHMENT_MAX_SIZE_BYTES / (1024 * 1024)) * 10) / 10;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { files: 1, fileSize: env.ATTACHMENT_MAX_SIZE_BYTES },
  // Filenames as UTF-8. multer's default reads them as Latin-1, which turned
  // "résumé.pdf" into "rÃ©sumÃ©.pdf" on the way in.
  defParamCharset: "utf8",
  fileFilter: (_req, file, callback) => {
    const check = checkAttachmentType(file.originalname, file.mimetype);
    if (!check.ok) {
      callback(new AppError(check.reason, 415, ErrorCodes.VALIDATION_ERROR, { fileName: file.originalname }));
      return;
    }
    // Stored, previewed and sent on as what the file actually is, not what
    // the uploading browser guessed.
    file.mimetype = check.contentType;
    callback(null, true);
  },
}).single("file");

/**
 * The name passed; now what the bytes are. A program under any name, and a
 * ZIP holding anything that could do harm, stop here — before anything is
 * stored or charged to the mailbox. An archive is unpacked as a stream in
 * zlib's worker threads, so other requests carry on meanwhile.
 */
async function checkContents(file: Express.Multer.File, next: NextFunction) {
  try {
    const verdict = await inspectAttachment(file.originalname, file.buffer);
    if (!verdict.ok) {
      next(new AppError(verdict.reason, 422, ErrorCodes.ATTACHMENT_BLOCKED, {
        fileName: file.originalname,
        check: verdict.code,
        ...(verdict.entry ? { entry: verdict.entry } : {}),
      }));
      return;
    }
    next();
  } catch (error) {
    next(error);
  }
}

export function attachmentUpload(req: Request, res: Response, next: NextFunction) {
  upload(req, res, (error) => {
    if (!error) {
      if (!req.file) {
        next(new AppError("Attachment file is required", 400, ErrorCodes.VALIDATION_ERROR));
        return;
      }
      if (req.file.size === 0) {
        next(new AppError(`${req.file.originalname} is empty.`, 422, ErrorCodes.VALIDATION_ERROR, { fileName: req.file.originalname }));
        return;
      }
      void checkContents(req.file, next);
      return;
    }
    if (error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE") {
      next(new AppError(`Attachments can be up to ${maxMb} MB each.`, 413, ErrorCodes.VALIDATION_ERROR, { maxBytes: env.ATTACHMENT_MAX_SIZE_BYTES }));
      return;
    }
    next(error);
  });
}
