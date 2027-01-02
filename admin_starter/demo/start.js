let refId = new URLSearchParams(location.search).get('invite');
if (refId) invite(+refId);
else render()
