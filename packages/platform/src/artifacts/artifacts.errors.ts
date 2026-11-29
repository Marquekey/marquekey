import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("08", {
  artifact_not_licensed: {
    status: 403,
    message: defineMessage("The license does not meet the access rule of this release"),
    nextStep: defineMessage("Move to a plan or state the release allows, or ask the vendor for access"),
  },
  artifact_yanked: {
    status: 410,
    message: defineMessage("This release was withdrawn"),
    nextStep: defineMessage("Pick a newer release"),
  },
  artifact_storage_unverified: {
    status: 409,
    message: defineMessage("The file storage was not verified"),
    nextStep: defineMessage("Verify the storage in the release settings, then try again"),
  },
  artifact_too_large: {
    status: 413,
    message: defineMessage("The file is larger than the instance allows"),
    nextStep: defineMessage("Upload a smaller file, or ask the operator to raise the limit"),
  },
  artifact_storage_in_use: {
    status: 409,
    message: defineMessage("The new storage does not hold the files of existing releases"),
    nextStep: defineMessage("Copy the bucket with your own tools, keeping the object keys, then verify again"),
  },
  artifact_not_ready: {
    status: 409,
    message: defineMessage("The release cannot be published yet"),
    nextStep: defineMessage("Upload at least one file and let every upload finish"),
  },
  artifact_status_conflict: {
    status: 409,
    message: defineMessage("The release is in a state that does not allow this change"),
    nextStep: defineMessage("Check the status of the release; a withdrawn release cannot change"),
  },
  artifact_exists: {
    status: 409,
    message: defineMessage("A release with this channel, name and version already exists"),
    nextStep: defineMessage("Pick another version, or edit the existing release"),
  },
  artifact_file_exists: {
    status: 409,
    message: defineMessage("The release already has a file for this platform and variant"),
    nextStep: defineMessage("Use another platform, or replace the release"),
  },
  artifact_storage_unavailable: {
    status: 503,
    message: defineMessage("The file storage cannot serve this file right now"),
    nextStep: defineMessage("Try again later; the vendor has to verify the file storage again"),
  },
  issuer_capability_missing: {
    status: 409,
    message: defineMessage("The issuer certificate cannot sign release manifests"),
    nextStep: defineMessage("Rotate the issuer of this mode, then publish again"),
  },
  artifact_upload_mismatch: {
    status: 422,
    message: defineMessage("The uploaded file does not match its declared size or checksum"),
    nextStep: defineMessage("Declare the size and the sha256 of the exact file you upload, then upload it again"),
  },
});
