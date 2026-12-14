import { camelCaseObject } from '@edx/frontend-platform';
import { logError } from '@edx/frontend-platform/logging';

import { RequestStatus } from '../../../data/constants';
import { selectEnableDiscussionBan } from '../../data/selectors';
import { setContentCreationRateLimited } from '../../data/slices';
import { updateThreadAbuseFlaggedCount } from '../../posts/data/slices';
import { getHttpErrorStatus } from '../../utils';
import {
  deleteComment, getCommentResponses, getThreadComments, postComment, updateComment,
} from './api';
import {
  deleteCommentDenied,
  deleteCommentFailed,
  deleteCommentRequest,
  deleteCommentSuccess,
  fetchCommentResponsesDenied,
  fetchCommentResponsesFailed,
  fetchCommentResponsesRequest,
  fetchCommentResponsesSuccess,
  fetchCommentsDenied,
  fetchCommentsFailed,
  fetchCommentsRequest,
  fetchCommentsSuccess,
  postCommentDenied,
  postCommentFailed,
  postCommentRequest,
  postCommentSuccess,
  updateCommentDenied,
  updateCommentFailed,
  updateCommentRequest,
  updateCommentSuccess,
} from './slices';

/**
 * Normalises comment data by mapping comments to ids, and grouping them by their
 * parent thread and comment.
 * @param data
 * @returns {{commentsInComments: {}, pagination, commentsById: {}, commentsInThreads: {}}}
 */
function normaliseComments(data) {
  const { pagination, results } = data;
  const commentsInThreads = {};
  const commentsInComments = {};
  const commentsById = {};
  const ids = [];
  const seenInComments = {};
  const seenInThreads = {};
  results.forEach(
    comment => {
      const { parentId, threadId, id } = comment;
      ids.push(id);
      if (parentId) {
        if (!commentsInComments[parentId]) {
          commentsInComments[parentId] = [];
          seenInComments[parentId] = new Set();
        }
        if (!seenInComments[parentId].has(id)) {
          seenInComments[parentId].add(id);
          commentsInComments[parentId].push(id);
        }
      } else {
        if (!commentsInThreads[threadId]) {
          commentsInThreads[threadId] = [];
          seenInThreads[threadId] = new Set();
        }
        if (!seenInThreads[threadId].has(id)) {
          seenInThreads[threadId].add(id);
          commentsInThreads[threadId].push(id);
        }
      }
      // Normalize editableFields to always be an array
      commentsById[id] = {
        ...comment,
        editableFields: comment.editableFields || [],
      };
    },
  );
  return {
    ids,
    commentsInThreads,
    commentsInComments,
    commentsById,
    pagination,
  };
}

// In-flight requests by key. Each value is that request's own entry, holding its
// abort signal, so a cancelled request never blocks an identical new one, and
// only the request that owns the key removes it.
const pendingThreadFetches = new Map();

export function fetchThreadComments(
  threadId,
  {
    page = 1,
    reverseOrder,
    threadType,
    enableInContextSidebar,
    showDeleted = false,
    signal,
    includeMuted,
  } = {},
) {
  return async (dispatch, getState) => {
    const requestKey = `${threadId}-p${page}-r${reverseOrder}-d${showDeleted}-m${includeMuted}`;
    const pending = pendingThreadFetches.get(requestKey);
    if (pending && !pending.signal?.aborted) {
      // The same request is already in flight; its own caller handles the result.
      return undefined;
    }
    const entry = { signal };
    pendingThreadFetches.set(requestKey, entry);
    try {
      dispatch(fetchCommentsRequest());
      const enableDiscussionBan = selectEnableDiscussionBan(getState());
      const data = await getThreadComments(threadId, {
        page, reverseOrder, threadType, enableInContextSidebar, showDeleted, enableDiscussionBan, signal, includeMuted,
      });
      dispatch(fetchCommentsSuccess({
        ...normaliseComments(camelCaseObject(data)),
        page,
        threadId,
      }));
      return RequestStatus.SUCCESSFUL;
    } catch (error) {
      if (signal?.aborted) {
        // Cancelled because the user moved on. That isn't a failure to show, so
        // nothing reads the result; the error UI is tracked per post by the caller.
        return undefined;
      }
      logError(error);
      if (getHttpErrorStatus(error) === 403) {
        dispatch(fetchCommentsDenied());
        return RequestStatus.DENIED;
      }
      dispatch(fetchCommentsFailed());
      return RequestStatus.FAILED;
    } finally {
      // A newer request may have taken over the key after this one was cancelled.
      if (pendingThreadFetches.get(requestKey) === entry) {
        pendingThreadFetches.delete(requestKey);
      }
    }
  };
}

/**
 * Tracks in-flight fetchCommentResponses calls by commentId.
 * Prevents duplicate parallel requests for the same comment's responses
 * when multiple re-renders or sort-order changes fire simultaneously.
 */
const pendingResponseFetches = new Set();

export function fetchCommentResponses(commentId, {
  page = 1, reverseOrder = true, showDeleted = false, includeMuted,
} = {}) {
  return async (dispatch, getState) => {
    const requestKey = `${commentId}-p${page}-r${reverseOrder}-d${showDeleted}-m${includeMuted}`;
    if (pendingResponseFetches.has(requestKey)) {
      return;
    }
    pendingResponseFetches.add(requestKey);
    try {
      dispatch(fetchCommentResponsesRequest({ commentId }));
      const enableDiscussionBan = selectEnableDiscussionBan(getState());
      const data = await getCommentResponses(commentId, {
        page, reverseOrder, showDeleted, enableDiscussionBan, includeMuted,
      });
      dispatch(fetchCommentResponsesSuccess({
        ...normaliseComments(camelCaseObject(data)),
        page,
        commentId,
      }));
    } catch (error) {
      if (getHttpErrorStatus(error) === 403) {
        dispatch(fetchCommentResponsesDenied());
      } else {
        dispatch(fetchCommentResponsesFailed());
      }
      logError(error);
    } finally {
      pendingResponseFetches.delete(requestKey);
    }
  };
}

export function editComment(commentId, comment) {
  return async (dispatch) => {
    try {
      dispatch(updateCommentRequest({ commentId }));
      const data = await updateComment(commentId, comment);
      const updatedComment = camelCaseObject(data);
      dispatch(updateCommentSuccess(updatedComment));
      // If the flagged state changed, update the parent thread's abuseFlaggedCount
      if (comment.flagged !== undefined) {
        const { threadId } = updatedComment;
        if (threadId) {
          const delta = comment.flagged ? 1 : -1;
          dispatch(updateThreadAbuseFlaggedCount({ threadId, delta }));
        }
      }
    } catch (error) {
      if (getHttpErrorStatus(error) === 403) {
        dispatch(updateCommentDenied());
      } else {
        dispatch(updateCommentFailed());
      }
      logError(error);
    }
  };
}

export function addComment(comment, threadId, parentId = null, enableInContextSidebar = false, recaptchaToken = '') {
  return async (dispatch) => {
    try {
      dispatch(postCommentRequest({
        comment,
        threadId,
        parentId,
        recaptchaToken,
      }));
      const data = await postComment(comment, threadId, parentId, enableInContextSidebar, recaptchaToken);
      dispatch(postCommentSuccess(camelCaseObject(data)));
      return true;
    } catch (error) {
      if (getHttpErrorStatus(error) === 403) {
        dispatch(postCommentDenied());
      } else if (getHttpErrorStatus(error) === 429) {
        dispatch(setContentCreationRateLimited());
      } else {
        dispatch(postCommentFailed());
      }
      logError(error);
      return false;
    }
  };
}

export function removeComment(commentId, threadId) {
  return async (dispatch) => {
    try {
      dispatch(deleteCommentRequest({ commentId }));
      await deleteComment(commentId);
      dispatch(deleteCommentSuccess({
        commentId,
        threadId,
      }));
    } catch (error) {
      if (getHttpErrorStatus(error) === 403) {
        dispatch(deleteCommentDenied());
      } else {
        dispatch(deleteCommentFailed());
      }
      logError(error);
    }
  };
}

export function performRestoreComment(commentId, courseId) {
  return async (dispatch) => {
    try {
      const { restoreComment } = await import('./api');
      await restoreComment(commentId, courseId);
      // Fetch the updated comment state by calling editComment with empty object
      // This will refresh the comment data from the backend
      await dispatch(editComment(commentId, {}));
      return { success: true };
    } catch (error) {
      logError(error);
      return { success: false, error: error.message };
    }
  };
}
