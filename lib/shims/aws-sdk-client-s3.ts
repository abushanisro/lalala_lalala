/**
 * Stands in for @aws-sdk/client-s3 in the frontend bundle (next.config.ts, resolveAlias).
 *
 * exceljs reads .xlsx files through unzipper. unzipper 0.12 (the release with the Zip Slip fix, CVE-2026-59972) has an
 * `Open.s3_v3` helper that require()s @aws-sdk/client-s3, which the frontend does not install, so the bundler could not resolve
 * it and `next build` failed. exceljs never calls that helper, so the frontend points the import at this empty module instead.
 */
export {};
