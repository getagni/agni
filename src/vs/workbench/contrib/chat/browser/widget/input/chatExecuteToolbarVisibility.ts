/**
 * Simplified composer hides the execute toolbar except while a request can be cancelled.
 */
export function getChatExecuteToolbarDisplay(hasActiveRequest: boolean): '' | 'none' {
	return hasActiveRequest ? '' : 'none';
}
