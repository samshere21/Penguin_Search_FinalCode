import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';
import 'dart:ui' as ui;
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:image_picker_platform_interface/image_picker_platform_interface.dart';
import 'package:penguin_search/penguin_theme.dart';
import 'package:penguin_search/screen/demo_entry_screen.dart';

const base='http://127.0.0.1:8183';
const member='Member passphrase for tests!';
const admin='Admin passphrase for tests!';
const testEmail='qatester@student.ysu.edu';
const ownerEmail='qaowner@student.ysu.edu';

class _TestGallery extends ImagePickerPlatform {
  @override
  Future<XFile?> getImageFromSource({required ImageSource source, ImagePickerOptions options = const ImagePickerOptions()}) async {
    return XFile.fromData(base64Decode('iVBORw0KGgoAAAANSUhEUgAAAMgAAABuCAIAAADtf8s6AAABw0lEQVR4nO3aK04EQRRA0RlCQsKS0Gg8C0CxBDRLGMUCxqPRbAGHYg0kOByKhE/mTs+Dc1SrzqvKTbWoXr88P61g146WHoC/SVgkhEVCWCSERUJYJIRFQlgkhEVCWCSOlx7g984vr5ceYd8etpulR/iu9dC7wk+ruj09+Xi+eX3b4zj7M6WtkZ/Cf3hWfZiy9nlhTdnZzogdmBcWIwiLhLBICIuEsEgIi4SwSAiLhLBICIvE4L8b9uPx/i5689nFVfTmQ+DEIiEsEsIiISwSwiIhLBLCIiEsEsIiISwSrnS+8LcvXjpOLBLCIiEsEsIiISwSwiIhLBLCIiEsEsIiISwSwiIhLBLCIiEsEsIiISwSwiIhLBLCIiEsEsIiISwSwiIhLBLCIiEsEsIiISwSwiIhLBLCIiEsEsIiISwSwiIhLBLCIiEsEsIiISwSwiIhLBLCIiEsEsIiISwSwiIhLBLCIiEsEsIiISwSwiIhLBLCIiEsEsIiISwSwiIhLBLrl+enpWf4sfPL66VHWNLDdrP0CF8beWKN2NnIlLWPDGs1Z393a9CqR34KOXxTTywOnLBICIuEsEgIi4SwSAiLhLBIvAOoeicwtu6VzAAAAABJRU5ErkJggg=='),name:'field-notebook.png',mimeType:'image/png');
  }
}
void main(){
 TestWidgetsFlutterBinding.ensureInitialized();
 setUpAll(() async {
   final fontDir=Platform.environment['QA_FONTS']!;
   for(final family in ['Roboto','Ahem']) {
     final loader=FontLoader(family);
     for(final weight in ['Regular','Medium','Bold']){
       loader.addFont(Future.value(ByteData.sublistView(File('$fontDir/Roboto-$weight.ttf').readAsBytesSync())));
     }
     await loader.load();
   }
   await (FontLoader('MaterialIcons')..addFont(Future.value(ByteData.sublistView(File('$fontDir/MaterialIcons-Regular.otf').readAsBytesSync())))).load();
 });
 testWidgets('Two students post a report, claim it, confirm return and open history through Flutter', (t) async {
  t.view.devicePixelRatio=1;t.view.physicalSize=const Size(390,844);addTearDown(t.view.reset);
  final boundary=GlobalKey();final screenshots=File(Platform.environment['QA_FIG']!).parent.path;
  final trace=<String>[];final sessions=<String>[];
  final previousPicker=ImagePickerPlatform.instance;ImagePickerPlatform.instance=_TestGallery();addTearDown(()=>ImagePickerPlatform.instance=previousPicker);
  Future<http.Response> wire(http.Request req) async {
    final result=Process.runSync('curl',['--noproxy','*','-sS','--max-time','12','-X',req.method,
      for(final header in req.headers.entries) ...['-H','${header.key}: ${header.value}'],
      if(req.bodyBytes.isNotEmpty) ...['--data-binary',utf8.decode(req.bodyBytes)],
      '--write-out','\n%{http_code}',req.url.toString()],stdoutEncoding:null);
    if(result.exitCode!=0)throw StateError('Could not reach fixture');
    final output=result.stdout as List<int>;final split=output.lastIndexOf(10);
    final status=int.parse(ascii.decode(output.sublist(split+1)));
    final body=output.sublist(0,split);
    trace.add('${req.method} ${req.url.path.replaceAll(RegExp(r"[a-f0-9-]{36}"),"{id}")} $status');
    if (req.url.path=='/api/auth/login' && status==200){
      final user=jsonDecode(utf8.decode(body))['user'];sessions.add('${user['appRole']}:${user['id']}');
    }
    return http.Response.bytes(body,status,headers:{'content-type':req.url.path.endsWith('/photo')?'image/jpeg':'application/json; charset=utf-8'});
  }
  Future<void> shot(String filename)async{
    await t.pumpAndSettle();
    await t.runAsync(() async {
      final image=await (boundary.currentContext!.findRenderObject()! as RenderRepaintBoundary).toImage(pixelRatio:1.5);
      final b=await image.toByteData(format:ui.ImageByteFormat.png);
      if(b==null)throw StateError('Image unavailable');
      await File('$screenshots/$filename.png').writeAsBytes(b.buffer.asUint8List());
      image.dispose();
    });
  }
  Future<void> click(Finder f)async{
    if(f.evaluate().isEmpty){print('Missing $f; screen: ${t.widgetList<Text>(find.byType(Text)).map((x)=>x.data).toList()}');}
    await Scrollable.ensureVisible(t.element(f.first),alignment:.35);await t.pumpAndSettle();await t.pump(const Duration(seconds:5));await t.pumpAndSettle();
    await t.tap(f.first);await t.pumpAndSettle();
  }
  Future<void> enterSign(String email,String pass,{bool open=true})async{
    if(open)await click(find.text('Sign in with your YSU account'));
    await t.enterText(find.byType(TextFormField).first,email);
    await t.enterText(find.byType(TextFormField).last,pass);
    await click(find.widgetWithText(FilledButton,'Sign in'));
  }
  Future<void> signout()async{
   await click(find.byTooltip('Account'));await click(find.text('Sign out'));
  }
  final outfile=File('$screenshots/../ui-wire.log');
  addTearDown(() {outfile.writeAsStringSync(trace.join('\n')+'\n');});
  await http.runWithClient(() async {
   await t.pumpWidget(RepaintBoundary(key:boundary,child:MaterialApp(theme:penguinTheme(),debugShowCheckedModeBanner:false,home:DemoEntryScreen(apiOrigin:base,onOpenDemo:(){}))));await t.pumpAndSettle();

   const creator='qa-new-student@student.ysu.edu';
   const claimant='qaowner@student.ysu.edu';
   const title='Notebook from lecture';
   await click(find.text('Create account'));
   await t.enterText(find.byKey(const Key('signup-email')),creator);
   await click(find.text('Send verification code'));
   await t.enterText(find.byKey(const Key('signup-code')),'0000000000000000');
   await t.enterText(find.byKey(const Key('signup-name')),'Alex');
   await t.enterText(find.byKey(const Key('signup-password')),member);
   await click(find.text('Verify and continue'));
   expect(find.textContaining('This code is invalid or expired.'),findsOneWidget);
   final contents=File(Platform.environment['QA_UI_TEST_MAILBOX']!).readAsStringSync();
   final code=contents.split('\n').firstWhere((line)=>RegExp(r'^([A-F0-9]{4} ){3}[A-F0-9]{4}$').hasMatch(line));
   await t.enterText(find.byKey(const Key('signup-code')),code);
   await click(find.text('Verify and continue'));
   await enterSign(creator,member,open:false);
   expect(find.text('Help it get home'),findsOneWidget);
   print('PASS F0 | New student created an account; wrong code showed an error; the code from the controlled inbox enabled sign-in and opened the member home.');
   await click(find.text('Help it get home'));
   await click(find.text('Post report'));
   print('POST VALIDATION: ${t.widgetList<Text>(find.byType(Text)).map((x)=>x.data).whereType<String>().where((x)=>x.contains("required")||x.contains("photo")).toList()}');
   expect(find.text('Report found item'),findsOneWidget);
   expect(trace.where((x)=>x=='POST /api/reports 201'),isEmpty);
   await click(find.text('Add a photo of the item *'));
   await t.enterText(find.byType(TextFormField).at(0),title);
   await t.enterText(find.byType(TextFormField).at(1),'Dark notebook with a pale label');
   await t.enterText(find.byType(TextFormField).at(2),'DeBartolo Hall');
   await shot('07-filled-report');
   await click(find.text('Post report'));
   expect(trace.where((x)=>x=='POST /api/reports 201'),hasLength(1));
   print('PASS F1 | Empty form stayed on report screen with zero posts; completed form with a selected PNG created one active report.');
   await signout();
   await enterSign(claimant,member);
   await click(find.text('Search').last);
   final search=find.byType(TextField).first;
   await t.enterText(search,'Notebook from lecture');
   await t.testTextInput.receiveAction(TextInputAction.search);await t.pumpAndSettle();
   expect(find.text('1 matching report'),findsOneWidget);
   final result=find.byWidgetPredicate((w)=>w is Text && w.data==title);
   expect(result,findsOneWidget);await click(result);
   await click(find.text('This is mine'));
   await t.enterText(find.byType(TextField).last,'There is a blue label inside.');
   await click(find.text('Send claim'));
   expect(find.text('Claim sent. Waiting for the poster to review it.'),findsOneWidget);
   await click(find.text('Close'));await t.pageBack();await t.pumpAndSettle();
   await signout();await enterSign(creator,member);
   await click(find.text('Claims').last);
   expect(find.text('There is a blue label inside.'),findsOneWidget);await shot('08-claim-review');
   await click(find.text('Approve'));
   print('PASS F2 | Second student found the report, submitted private evidence, and the poster saw it and approved the claim.');
   await click(find.text('Claims').last);
   await click(find.text('I returned this item'));
   await click(find.text('Confirm'));
   expect(find.text('You confirmed. Waiting for the other person.'),findsWidgets);
   await signout();await enterSign(claimant,member);
   await click(find.text('Claims').last);
   await click(find.text('I received this item'));await click(find.text('Confirm'));
   await click(find.text('My reports').last);await click(find.text('Returned').last);
   expect(find.text(title),findsOneWidget);await shot('09-return-history');
   await signout();await enterSign(creator,member);
   expect(find.text(title),findsNothing);
   await click(find.text('My reports').last);await click(find.text('Returned').last);
   expect(find.text(title),findsOneWidget);
   print('PASS F3 | Finder first saw the waiting state. After the recipient confirmed, both students saw Notebook from lecture under Returned and the home feed omitted it.');
   await t.pumpWidget(const SizedBox());
  },()=>MockClient(wire));
 });
}
